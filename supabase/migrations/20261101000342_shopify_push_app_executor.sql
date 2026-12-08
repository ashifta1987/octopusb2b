-- 342 · Shopify push: the Shopify app (octopus-dropship) becomes the only executor (8 Dec 2026).
-- PRICING-V2 NOTE: 341 and 342 are taken on main and on both databases — the pricing-v2 stream must skip both numbers.
--
-- 1. ds_push_claim_for_shop — claims due push jobs for ONE Shopify store (by shop domain), so the app can never lock another
--    store's jobs. Same rules as ds_push_claim (active shopify connection, due or stale-running jobs, skip locked).
--    Private: service_role only; called by octopusb2b's internal route /api/internal/dropship/shopify/push/claim.
-- 2. ds_push_enqueue — unchanged except the payload gains 'payload_version' = 1 and 'weight_g' per variant (Shopify shipping
--    rates are wrong without it). Body otherwise identical to the definition on live and staging (byte-identical, 8 Dec).
-- Additive: no table, column or policy changes; existing grants on ds_push_enqueue are kept by create or replace.

create or replace function public.ds_push_claim_for_shop(p_worker text, p_shop_domain text, p_limit integer default 5)
returns setof jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare j public.dropship_push_jobs;
begin
  for j in
    select q.* from public.dropship_push_jobs q
      join public.store_connections c on c.id = q.store_connection_id and c.status = 'active' and c.platform = 'shopify'
                                     and c.shop_domain = lower(btrim(coalesce(p_shop_domain, '')))
     where (q.status in ('queued', 'retry_wait') and q.next_attempt_at <= now())
        or (q.status = 'running' and q.locked_at < now() - interval '10 minutes')   -- resume after a crashed worker
     order by q.next_attempt_at, q.created_at
     limit greatest(1, least(coalesce(p_limit, 5), 50))
     for update of q skip locked
  loop
    update public.dropship_push_jobs set status = 'running', locked_at = now(), locked_by = left(coalesce(p_worker, 'worker'), 80),
           attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
     where id = j.id returning * into j;
    return next jsonb_build_object('id', j.id, 'kind', j.kind, 'org_id', j.org_id, 'store_connection_id', j.store_connection_id,
      'product_id', j.product_id, 'attempts', j.attempts, 'max_attempts', j.max_attempts, 'payload', j.payload);
  end loop;
end $function$;

revoke all on function public.ds_push_claim_for_shop(text, text, integer) from public, anon, authenticated;
grant execute on function public.ds_push_claim_for_shop(text, text, integer) to service_role;

CREATE OR REPLACE FUNCTION public.ds_push_enqueue(p_product_ids uuid[], p_options jsonb, p_confirm_below_min uuid[], p_request_key uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := assert_dropship_new_activity();
  v_conn public.store_connections;
  v_batch public.dropship_push_batches;
  v_opts jsonb;
  v_pub text := coalesce(nullif(p_options ->> 'publish_as', ''), 'draft');
  v_coll text := nullif(btrim(coalesce(p_options ->> 'collection', '')), '');
  v_pid uuid;
  st jsonb;
  v_prob jsonb;
  v_link public.dropship_product_links;
  v_lst public.dropship_listings;
  v_payload jsonb;
  v_pricing jsonb;
  v_queued integer := 0;
  v_already integer := 0;
  v_blocked jsonb := '[]'::jsonb;
  v_confirmed boolean;
  v_code text;
  v_msg text;
  v_job_id uuid;
begin
  perform ds_feature_guard('import_list');
  if p_request_key is null then raise exception 'INVALID_INPUT: request key missing.'; end if;
  if coalesce(array_length(p_product_ids, 1), 0) = 0 or array_length(p_product_ids, 1) > 100 then
    raise exception 'INVALID_INPUT: Choose between 1 and 100 products.';
  end if;
  v_conn := ds_active_connection(v_org);
  if v_conn.id is null then
    raise exception 'STORE_NOT_CONNECTED: Connect a store first. Nothing was pushed.';
  end if;
  select * into v_batch from public.dropship_push_batches where org_id = v_org and request_key = p_request_key;
  if v_batch.id is not null then
    return jsonb_build_object('ok', true, 'replayed', true, 'batch_id', v_batch.id,
      'queued', (select count(*) from public.dropship_push_jobs where batch_id = v_batch.id and status <> 'blocked'),
      'blocked', (select coalesce(jsonb_agg(ds_job_json(j)), '[]'::jsonb) from public.dropship_push_jobs j where j.batch_id = v_batch.id and j.status = 'blocked'));
  end if;
  if v_pub not in ('draft', 'active') then raise exception 'INVALID_INPUT'; end if;
  if v_coll is not null and (length(v_coll) > 120 or jsonb_array_length(ds_text_problems(p_product_ids[1], jsonb_build_object('collection', v_coll))) > 0) then
    raise exception 'TEXT_CHECK: collection';
  end if;
  v_opts := jsonb_build_object('publish_as', v_pub, 'collection', v_coll,
    'push_images', coalesce((p_options ->> 'push_images')::boolean, true), 'push_seo', coalesce((p_options ->> 'push_seo')::boolean, true),
    'keep_synced', coalesce((p_options ->> 'keep_synced')::boolean, true));
  insert into public.dropship_push_batches (org_id, store_connection_id, kind, request_key, options, requested_by)
  values (v_org, v_conn.id, 'push', p_request_key, v_opts, auth.uid()) returning * into v_batch;

  foreach v_pid in array (select array_agg(distinct x) from unnest(p_product_ids) x) loop
    st := ds_listing_state(v_org, v_pid, true);
    v_code := null; v_msg := null;
    if st is null then
      v_code := 'NOT_AVAILABLE'; v_msg := 'This product is not available to push.';
    elsif exists (select 1 from public.dropship_push_jobs where store_connection_id = v_conn.id and product_id = v_pid and status in ('queued', 'running', 'retry_wait')) then
      v_already := v_already + 1;
      continue;
    else
      select p into v_prob from jsonb_array_elements(st -> 'problems') p where (p ->> 'blocking')::boolean limit 1;
      if v_prob is not null then
        v_code := v_prob ->> 'code'; v_msg := v_prob ->> 'message';
      end if;
      v_prob := null;
      v_confirmed := v_pid = any(coalesce(p_confirm_below_min, '{}'));
      if v_code is null and exists (select 1 from jsonb_array_elements(st -> 'variants') x where (x ->> 'include')::boolean and (x ->> 'below_min')::boolean) and not v_confirmed then
        v_code := 'BELOW_MIN';
        v_msg := (select format('Price %s gives %s%%, below your %s%% minimum.', ds_fmt_money((x ->> 'price_minor')::bigint, st ->> 'currency'), round((x ->> 'profit_bp')::numeric / 100, 1), round((st ->> 'min_profit_bp')::numeric / 100, 1))
                    from jsonb_array_elements(st -> 'variants') x where (x ->> 'include')::boolean and (x ->> 'below_min')::boolean
                   order by (x ->> 'profit_bp')::integer limit 1);
      end if;
    end if;
    if v_code is not null then
      insert into public.dropship_push_jobs (batch_id, org_id, store_connection_id, product_id, kind, status, error_code, error_message, finished_at)
      values (v_batch.id, v_org, v_conn.id, v_pid, 'push', 'blocked', v_code, v_msg, now()) returning id into v_job_id;
      v_blocked := v_blocked || jsonb_build_array(jsonb_build_object('job_id', v_job_id, 'product_id', v_pid, 'code', v_code, 'message', v_msg));
      continue;
    end if;

    select * into v_link from public.dropship_product_links where store_connection_id = v_conn.id and product_id = v_pid and status = 'linked';
    select * into v_lst from public.dropship_listings where org_id = v_org and product_id = v_pid;
    -- merchant-safe payload: listing copy + DS model numbers + prices; never supplier, cost or Sourcing fields
    v_payload := jsonb_build_object(
      'payload_version', 1,   -- 342: versioned contract (lib/dropship-push-contract.ts, Remix app app/lib/push/contract.ts)
      'listing_ref', coalesce(v_lst.id::text, md5(v_org::text || v_pid::text)),
      'product_gid', v_link.product_gid,
      'title', st ->> 'title',
      'description_html', ds_text_to_html(st ->> 'description'),
      'vendor', st ->> 'vendor', 'product_type', st ->> 'product_type',
      'tags', st -> 'tags', 'collection', coalesce(v_coll, st ->> 'collection'),
      'handle', st ->> 'handle',
      'seo', case when (v_opts ->> 'push_seo')::boolean then jsonb_build_object('title', st ->> 'seo_title', 'description', st ->> 'seo_description') else null end,
      'status', upper(v_pub),
      'images', case when (v_opts ->> 'push_images')::boolean then st -> 'image_urls' else (st -> 'image_urls') -> 0 end,
      'currency', st ->> 'currency', 'currency_exponent', (st ->> 'currency_exponent')::integer,
      'location_gid', v_conn.octopus_location_id,
      'sync', jsonb_build_object('stock', (st ->> 'sync_stock')::boolean and (v_opts ->> 'keep_synced')::boolean,
                                 'price', (st ->> 'sync_price')::boolean and (v_opts ->> 'keep_synced')::boolean),
      'variants', (select jsonb_agg(jsonb_build_object('variant_id', x -> 'variant_id', 'model_no', x -> 'model_no', 'sku', x -> 'store_sku',
                     'options', x -> 'options', 'price_minor', x -> 'price_minor', 'compare_at_minor', x -> 'compare_at_minor',
                     'stock_status', x -> 'stock_status',
                     -- 342: weight per variant for Shopify shipping rates (item master first, else the product's weight)
                     'weight_g', (select coalesce(im.weight_g, dp.weight_g) from public.dropship_variants dv
                                    join public.dropship_products dp on dp.id = dv.product_id
                                    left join public.item_master im on im.id = dv.item_id
                                   where dv.id = (x ->> 'variant_id')::uuid),
                     'variant_gid', (select vl.variant_gid from public.dropship_variant_links vl where vl.product_link_id = v_link.id and vl.variant_id = (x ->> 'variant_id')::uuid),
                     'inventory_item_gid', (select vl.inventory_item_gid from public.dropship_variant_links vl where vl.product_link_id = v_link.id and vl.variant_id = (x ->> 'variant_id')::uuid)))
                   from jsonb_array_elements(st -> 'variants') x where (x ->> 'include')::boolean));
    v_pricing := jsonb_build_object('currency', st ->> 'currency', 'fx', st -> 'fx', 'market', st ->> 'market', 'method', st ->> 'method',
      'duty_mode', st ->> 'duty_mode', 'min_profit_bp', st -> 'min_profit_bp', 'price_mode', st ->> 'price_mode', 'rules', st -> 'rules',
      'confirmed_below_min', v_confirmed and exists (select 1 from jsonb_array_elements(st -> 'variants') x where (x ->> 'include')::boolean and (x ->> 'below_min')::boolean),
      'variants', (select jsonb_agg(jsonb_build_object('variant_id', x -> 'variant_id', 'landed_usd_cents', x -> 'landed_usd_cents', 'landed', x -> 'landed',
                     'rule_band', x -> 'rule_band', 'price_minor', x -> 'price_minor', 'compare_at_minor', x -> 'compare_at_minor',
                     'profit_bp', x -> 'profit_bp', 'below_min', x -> 'below_min', 'manual', x -> 'manual'))
                   from jsonb_array_elements(st -> 'variants') x where (x ->> 'include')::boolean),
      'calculated_at', now());
    insert into public.dropship_push_jobs (batch_id, org_id, store_connection_id, product_id, listing_id, kind, status, payload, pricing)
    values (v_batch.id, v_org, v_conn.id, v_pid, v_lst.id, 'push', 'queued', v_payload, v_pricing);
    v_queued := v_queued + 1;
    if (v_pricing ->> 'confirmed_below_min')::boolean then
      perform write_audit('ds_push.below_min_confirmed', 'dropship_products', v_pid::text, jsonb_build_object('org_id', v_org, 'batch_id', v_batch.id));
    end if;
  end loop;
  perform write_audit('ds_push.enqueued', 'dropship_push_batches', v_batch.id::text,
    jsonb_build_object('org_id', v_org, 'queued', v_queued, 'already_queued', v_already, 'blocked', jsonb_array_length(v_blocked)));
  return jsonb_build_object('ok', true, 'replayed', false, 'batch_id', v_batch.id, 'queued', v_queued, 'already_queued', v_already, 'blocked', v_blocked);
end $function$;
