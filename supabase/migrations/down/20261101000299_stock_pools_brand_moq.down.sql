-- quote privacy (299) undone: pp_quote / pp_mark_quoted as in 298, table-level select again
drop function if exists public.pp_my_private_stock();
drop function if exists public.pp_pending_quote(uuid);
create or replace function public.pp_quote(p_pool uuid, p_unit_cost_cents bigint, p_qty integer, p_free_days integer,
                                           p_storage_terms text, p_abandonment text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  pp public.private_pools;
  v_total bigint;
  v_appr jsonb;
  v_fee uuid := (select id from public.fee_versions where status = 'active' order by created_at desc limit 1);
begin
  perform public.pp_staff_guard();
  select * into pp from public.private_pools where id = p_pool for update;
  if pp.id is null then raise exception 'NOT_FOUND'; end if;
  if pp.status not in ('requested', 'quoted') then raise exception 'NOT_QUOTABLE: this pool is %', pp.status; end if;
  if p_unit_cost_cents is null or p_unit_cost_cents <= 0 then raise exception 'INVALID_COST: enter the unit cost at this volume'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'INVALID_QTY: enter the quantity'; end if;
  if p_free_days is null or p_free_days < 0 then raise exception 'INVALID_FREE_DAYS: enter the free storage period in days (0 or more)'; end if;
  if length(btrim(coalesce(p_abandonment, ''))) < 10 then raise exception 'ABANDONMENT_REQUIRED: write the abandonment clause'; end if;
  v_total := p_unit_cost_cents * p_qty;
  update public.private_pools
     set agreed_unit_cost_cents = p_unit_cost_cents, agreed_qty = p_qty, storage_free_days = p_free_days,
         storage_terms = nullif(btrim(coalesce(p_storage_terms, '')), ''), abandonment_clause = btrim(p_abandonment),
         fee_version_id = v_fee, quote_note = nullif(btrim(coalesce(p_note, '')), ''), quoted_by = auth.uid(), updated_at = now()
   where id = pp.id;
  v_appr := public.request_approval(pp.merchant_id, 'dropship', 'private_pool', pp.id::text, v_total, null,
                                    format('Private pool %s: %s units at %s', pp.code, p_qty, public.ds_order_usd(p_unit_cost_cents)));
  update public.private_pools set approval_id = (v_appr ->> 'id')::uuid where id = pp.id;
  if v_appr ->> 'status' = 'approved' then
    perform public.pp_mark_quoted(pp.id);
  end if;
  perform write_audit('private_pool.quoted', 'private_pools', pp.id::text, jsonb_build_object('total_cents', v_total, 'approval', v_appr));
  return jsonb_build_object('ok', true, 'total_cents', v_total, 'approval', v_appr,
    'status', (select status from public.private_pools where id = pp.id));
end $$;

create or replace function public.pp_mark_quoted(p_pool uuid)
returns void language plpgsql security definer set search_path = public as $$
declare pp public.private_pools;
begin
  update public.private_pools set status = 'quoted', quoted_at = now(), updated_at = now() where id = p_pool and status in ('requested', 'quoted')
  returning * into pp;
  if pp.id is not null then
    perform public.ds_notify(pp.merchant_id, null, 'Your private dropshipping quote is ready',
      format('%s units at %s each, %s in total. Accept it to receive the stock purchase invoice.', pp.agreed_qty,
             public.ds_order_usd(pp.agreed_unit_cost_cents), public.ds_order_usd(pp.agreed_unit_cost_cents * pp.agreed_qty)),
      '/account/dropship/private-stock', 'pp-quoted:' || pp.id || ':' || coalesce(pp.approval_id::text, ''));
  end if;
end $$;

revoke select on public.private_pools from authenticated;
grant select on public.private_pools to authenticated;
alter table public.private_pools drop column if exists pending_quote;

-- down 299 · stock pools pass 3. Refuses (CHECK) while brand / MOQ pools without a unit cost exist — close them first.
drop function if exists public.pp_allocate_moq(uuid, integer);
drop function if exists public.pp_record_title(uuid, uuid, bigint);
drop trigger if exists trg_pp_link_brand_product on public.private_pools;
drop function if exists public.pp_link_brand_product();
drop trigger if exists trg_pp_on_brand_production on public.brand_projects;
drop function if exists public.pp_on_brand_production();
revoke select (brand_project_id) on public.dropship_products from authenticated;
drop index if exists public.dropship_products_brand_project_idx;
alter table public.dropship_products drop column if exists brand_project_id;
drop trigger if exists trg_ds_variant_brand_guard on public.dropship_variants;
drop function if exists public.ds_variant_brand_guard();
drop trigger if exists trg_pp_brand_guard on public.private_pools;
drop function if exists public.pp_brand_guard();
drop index if exists public.private_pools_moq_merchant_uidx;
drop index if exists public.private_pools_brand_uidx;
alter table public.private_pools drop constraint if exists private_pools_brand_not_shared;
alter table public.private_pools drop constraint if exists private_pools_brand_exclusive;
alter table public.private_pools drop constraint if exists private_pools_quoted;
alter table public.private_pools add constraint private_pools_quoted check (status in ('requested', 'closed') or (agreed_unit_cost_cents is not null and agreed_qty is not null));
