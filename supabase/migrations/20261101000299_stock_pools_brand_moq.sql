-- 299 · Stock pools, pass 3: Make My Brand and MOQ pools feed private pools.
--   · a brand project entering "production" creates an exclusive private pool for that customer automatically
--   · exclusive = true on a brand-project pool is irreversible, and its variant can never sell from the public pool
--   · a brand pool can't be shared (no MOQ pool on it)
--   · the dropship product made from a brand project links to it (artwork route, logos, method, packaging, colours are read from
--     the project — there are no separate proof / sample tables in this system to link)
--   · MOQ pool fill: units allocated to participants in proportion to committed (paid) quantity — one private pool each
--   · title for brand / MOQ pools is recorded against a fully paid invoice (pp_record_title) — never before payment

alter table public.private_pools drop constraint if exists private_pools_quoted;
alter table public.private_pools add constraint private_pools_quoted check (
  status in ('requested', 'closed')
  or (agreed_qty is not null and (agreed_unit_cost_cents is not null or brand_project_id is not null or moq_pool_id is not null)));
alter table public.private_pools drop constraint if exists private_pools_brand_exclusive;
alter table public.private_pools add constraint private_pools_brand_exclusive check (brand_project_id is null or exclusive);
alter table public.private_pools drop constraint if exists private_pools_brand_not_shared;
alter table public.private_pools add constraint private_pools_brand_not_shared check (brand_project_id is null or moq_pool_id is null);
create unique index if not exists private_pools_brand_uidx on public.private_pools (brand_project_id) where brand_project_id is not null;
create unique index if not exists private_pools_moq_merchant_uidx on public.private_pools (moq_pool_id, merchant_id) where moq_pool_id is not null;

create or replace function public.pp_brand_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.brand_project_id is not null and (new.exclusive is distinct from old.exclusive or new.brand_project_id is distinct from old.brand_project_id) then
    raise exception 'BRAND_EXCLUSIVE: a Make My Brand pool is exclusive for good — branded goods never move to the public pool';
  end if;
  return new;
end $$;
revoke all on function public.pp_brand_guard() from public, anon, authenticated;
drop trigger if exists trg_pp_brand_guard on public.private_pools;
create trigger trg_pp_brand_guard before update on public.private_pools for each row execute function public.pp_brand_guard();

-- a variant that sells a brand pool's stock never becomes public
create or replace function public.ds_variant_brand_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.pool_kind = 'public' and exists (select 1 from public.private_pools pp where pp.variant_id = new.id and pp.brand_project_id is not null) then
    raise exception 'BRAND_EXCLUSIVE: this variant sells branded goods from a Make My Brand project; it can never sell from the public pool';
  end if;
  return new;
end $$;
revoke all on function public.ds_variant_brand_guard() from public, anon, authenticated;
drop trigger if exists trg_ds_variant_brand_guard on public.dropship_variants;
create trigger trg_ds_variant_brand_guard before update of pool_kind on public.dropship_variants for each row execute function public.ds_variant_brand_guard();

-- the dropship product made from a brand project keeps the link (artwork route, logos, method, packaging and colours stay on the
-- project, so a replenishment run reads exactly the same spec)
alter table public.dropship_products add column if not exists brand_project_id uuid references public.brand_projects(id) on delete restrict;
create index if not exists dropship_products_brand_project_idx on public.dropship_products (brand_project_id);
grant select (brand_project_id) on public.dropship_products to authenticated;

-- automatic, not a checkbox: "production" creates the customer's exclusive private pool
create or replace function public.pp_on_brand_production()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if new.status = 'production' and old.status is distinct from 'production'
     and not exists (select 1 from public.private_pools where brand_project_id = new.id) then
    insert into public.private_pools (merchant_id, sourcing_product_id, status, requested_qty, agreed_qty, wants_branding, brand_project_id, exclusive, request_note)
    values (new.org_id, new.product_id, 'in_production', new.quantity, coalesce(new.quantity, 1), true, new.id, true,
            'Created automatically when Make My Brand project ' || new.ref || ' went into production.')
    returning id into v_id;
    perform write_audit('private_pool.from_brand_project', 'private_pools', v_id::text, jsonb_build_object('brand_project', new.id, 'ref', new.ref));
  end if;
  return new;
end $$;
revoke all on function public.pp_on_brand_production() from public, anon, authenticated;
drop trigger if exists trg_pp_on_brand_production on public.brand_projects;
create trigger trg_pp_on_brand_production after update of status on public.brand_projects for each row execute function public.pp_on_brand_production();

-- attaching a brand pool's variant also links its product to the brand project
create or replace function public.pp_link_brand_product()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.brand_project_id is not null and new.variant_id is not null and new.variant_id is distinct from old.variant_id then
    update public.dropship_products set brand_project_id = new.brand_project_id
     where id = (select product_id from public.dropship_variants where id = new.variant_id) and brand_project_id is distinct from new.brand_project_id;
  end if;
  return new;
end $$;
revoke all on function public.pp_link_brand_product() from public, anon, authenticated;
drop trigger if exists trg_pp_link_brand_product on public.private_pools;
create trigger trg_pp_link_brand_product after update of variant_id on public.private_pools for each row execute function public.pp_link_brand_product();

-- title for a brand / MOQ pool: recorded against an invoice of that merchant that is paid in full — never before
create or replace function public.pp_record_title(p_pool uuid, p_document uuid, p_unit_cost_cents bigint default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  pp public.private_pools;
  d public.documents;
  v_unit bigint;
  v_sp uuid;
begin
  perform public.pp_staff_guard();
  select * into pp from public.private_pools where id = p_pool for update;
  if pp.id is null then raise exception 'NOT_FOUND'; end if;
  if pp.brand_project_id is null and pp.moq_pool_id is null then raise exception 'USE_QUOTE_FLOW: a requested pool gets its title through its own stock purchase invoice'; end if;
  if exists (select 1 from public.stock_purchases where private_pool_id = pp.id and title_transferred_at is not null) then raise exception 'ALREADY_TITLED'; end if;
  select * into d from public.documents where id = p_document;
  if d.id is null or d.org_id is distinct from pp.merchant_id then raise exception 'NOT_THIS_MERCHANT: choose an invoice of this merchant'; end if;
  if coalesce(d.paid_cents, 0) < coalesce(d.amount_cents, 0) or coalesce(d.amount_cents, 0) <= 0 then
    raise exception 'NOT_PAID: title passes only once the invoice is paid in full';
  end if;
  v_unit := coalesce(p_unit_cost_cents, pp.agreed_unit_cost_cents, greatest(1, d.amount_cents / greatest(pp.agreed_qty, 1)));
  insert into public.stock_purchases (private_pool_id, merchant_id, qty, unit_cost_cents, total_cents, invoice_id, paid_at, title_transferred_at)
  values (pp.id, pp.merchant_id, pp.agreed_qty, v_unit, v_unit * pp.agreed_qty, d.id, now(), now())
  returning id into v_sp;
  insert into public.stock_owners (kind, org_id, display_name)
  select 'merchant', pp.merchant_id, left(coalesce((select name from public.organizations where id = pp.merchant_id), 'Merchant'), 160)
  on conflict do nothing;
  update public.private_pools set agreed_unit_cost_cents = coalesce(agreed_unit_cost_cents, v_unit), updated_at = now() where id = pp.id;
  perform write_audit('private_pool.title_recorded', 'stock_purchases', v_sp::text, jsonb_build_object('pool', pp.id, 'document', d.id));
  return jsonb_build_object('ok', true, 'stock_purchase_id', v_sp);
end $$;
revoke all on function public.pp_record_title(uuid, uuid, bigint) from public, anon;
grant execute on function public.pp_record_title(uuid, uuid, bigint) to authenticated, service_role;

-- the attach step accepts brand / MOQ pools once titled (they are in production, not 'paid')
-- (pp_attach_variant already accepts paid / in_production / stocked and requires the merchant owner row = title)

-- MOQ pool fill: allocate the produced units in proportion to committed (paid) quantity, largest remainder, one pool each
create or replace function public.pp_allocate_moq(p_pool uuid, p_units integer default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  p public.pools;
  v_units integer;
  v_total bigint;
  v_left integer;
  r record;
  v_out jsonb := '[]'::jsonb;
begin
  perform public.pp_staff_guard();
  select * into p from public.pools where id = p_pool for update;
  if p.id is null then raise exception 'NOT_FOUND'; end if;
  if exists (select 1 from public.private_pools where moq_pool_id = p.id) then raise exception 'ALREADY_ALLOCATED: this MOQ pool was already allocated'; end if;
  select coalesce(sum(qty), 0) into v_total from public.pool_pledges where pool_id = p.id and status::text in ('paid', 'confirmed', 'shipped', 'delivered');
  if v_total <= 0 then raise exception 'NOTHING_COMMITTED: no paid pledges to allocate'; end if;
  if v_total < p.target_qty then raise exception 'NOT_FILLED: % of % committed', v_total, p.target_qty; end if;
  v_units := coalesce(p_units, p.target_qty);
  if v_units <= 0 then raise exception 'INVALID_UNITS'; end if;
  create temporary table if not exists pp_alloc_tmp (org_id uuid, committed integer, base integer, rem numeric) on commit drop;
  delete from pp_alloc_tmp;
  insert into pp_alloc_tmp
  select org_id, sum(qty)::int, floor(sum(qty)::numeric * v_units / v_total)::int, (sum(qty)::numeric * v_units / v_total) - floor(sum(qty)::numeric * v_units / v_total)
    from public.pool_pledges where pool_id = p.id and status::text in ('paid', 'confirmed', 'shipped', 'delivered') group by org_id;
  select v_units - coalesce(sum(base), 0) into v_left from pp_alloc_tmp;
  update pp_alloc_tmp t set base = base + 1
   where t.org_id in (select org_id from pp_alloc_tmp order by rem desc, committed desc, org_id limit greatest(v_left, 0));
  for r in select * from pp_alloc_tmp where base > 0 order by org_id loop
    insert into public.private_pools (merchant_id, sourcing_product_id, status, requested_qty, agreed_qty, agreed_unit_cost_cents, moq_pool_id, exclusive, request_note)
    values (r.org_id, p.product_id, 'in_production', r.committed, r.base,
            case when p.currency = 'USD' then nullif(coalesce(p.final_price_minor, p.pool_price_minor), 0) end, p.id, true,
            format('Allocated %s of %s units from MOQ pool %s (committed %s).', r.base, v_units, p.code, r.committed));
    v_out := v_out || jsonb_build_array(jsonb_build_object('org_id', r.org_id, 'committed', r.committed, 'allocated', r.base));
  end loop;
  perform write_audit('private_pool.moq_allocated', 'pools', p.id::text, jsonb_build_object('units', v_units, 'committed', v_total, 'allocations', v_out));
  return jsonb_build_object('ok', true, 'units', v_units, 'committed', v_total, 'allocations', v_out);
end $$;
revoke all on function public.pp_allocate_moq(uuid, integer) from public, anon;
grant execute on function public.pp_allocate_moq(uuid, integer) to authenticated, service_role;

-- ───────── quote privacy: an unapproved quote is never readable by the merchant ─────────
-- The draft (cost, quantity, terms) waits in pending_quote — not granted to signed-in users — and is copied onto the pool only
-- when it is approved. Staff read the draft through pp_pending_quote(). A re-quote while the approval is pending updates that
-- approval's amount (request_approval would otherwise return the old one unchanged).
alter table public.private_pools add column if not exists pending_quote jsonb;
revoke select on public.private_pools from authenticated;
grant select (id, code, merchant_id, variant_id, sourcing_product_id, status, requested_qty, wants_branding, target_market, request_note,
              agreed_unit_cost_cents, agreed_qty, brand_project_id, moq_pool_id, exclusive, storage_free_until, created_by, created_at, updated_at,
              closed_at, assigned_to, due_at, storage_free_days, storage_terms, abandonment_clause, fee_version_id, quote_note, quoted_at, quoted_by,
              approval_id) on public.private_pools to authenticated;

create or replace function public.pp_quote(p_pool uuid, p_unit_cost_cents bigint, p_qty integer, p_free_days integer,
                                           p_storage_terms text, p_abandonment text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  pp public.private_pools;
  v_total bigint;
  v_appr jsonb;
  v_pending uuid;
  v_fee uuid := (select id from public.fee_versions where status = 'active' order by created_at desc limit 1);
  v_reason text;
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
  v_reason := format('Private pool %s: %s units at %s', pp.code, p_qty, public.ds_order_usd(p_unit_cost_cents));
  update public.private_pools
     set pending_quote = jsonb_build_object('unit_cost_cents', p_unit_cost_cents, 'qty', p_qty, 'free_days', p_free_days,
                           'storage_terms', nullif(btrim(coalesce(p_storage_terms, '')), ''), 'abandonment', btrim(p_abandonment),
                           'fee_version_id', v_fee, 'note', nullif(btrim(coalesce(p_note, '')), ''), 'by', auth.uid(), 'at', now()),
         updated_at = now()
   where id = pp.id;
  select id into v_pending from public.approvals where service = 'dropship' and ref_type = 'private_pool' and ref_id = pp.id::text and status = 'pending';
  if v_pending is not null then
    update public.approvals set amount_cents = v_total, reason = v_reason where id = v_pending;   -- re-quote: the approver sees the new amount
  end if;
  v_appr := public.request_approval(pp.merchant_id, 'dropship', 'private_pool', pp.id::text, v_total, null, v_reason);
  update public.private_pools set approval_id = (v_appr ->> 'id')::uuid where id = pp.id;
  if v_appr ->> 'status' = 'approved' then perform public.pp_mark_quoted(pp.id); end if;
  perform write_audit('private_pool.quoted', 'private_pools', pp.id::text, jsonb_build_object('total_cents', v_total, 'approval', v_appr));
  return jsonb_build_object('ok', true, 'total_cents', v_total, 'approval', v_appr, 'status', (select status from public.private_pools where id = pp.id));
end $$;

create or replace function public.pp_mark_quoted(p_pool uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  pp public.private_pools;
  q jsonb;
begin
  select * into pp from public.private_pools where id = p_pool and status in ('requested', 'quoted') for update;
  if pp.id is null then return; end if;
  q := pp.pending_quote;
  update public.private_pools
     set status = 'quoted', quoted_at = now(),
         agreed_unit_cost_cents = coalesce((q ->> 'unit_cost_cents')::bigint, agreed_unit_cost_cents), agreed_qty = coalesce((q ->> 'qty')::int, agreed_qty),
         storage_free_days = coalesce((q ->> 'free_days')::int, storage_free_days), storage_terms = case when q is null then storage_terms else q ->> 'storage_terms' end,
         abandonment_clause = coalesce(q ->> 'abandonment', abandonment_clause), fee_version_id = coalesce((q ->> 'fee_version_id')::uuid, fee_version_id),
         quote_note = case when q is null then quote_note else q ->> 'note' end, quoted_by = coalesce((q ->> 'by')::uuid, quoted_by),
         pending_quote = null, updated_at = now()
   where id = pp.id
  returning * into pp;
  perform public.ds_notify(pp.merchant_id, null, 'Your private dropshipping quote is ready',
    format('%s units at %s each, %s in total. Accept it to receive the stock purchase invoice.', pp.agreed_qty,
           public.ds_order_usd(pp.agreed_unit_cost_cents), public.ds_order_usd(pp.agreed_unit_cost_cents * pp.agreed_qty)),
    '/account/dropship/private-stock', 'pp-quoted:' || pp.id || ':' || coalesce(pp.approval_id::text, ''));
end $$;

create or replace function public.pp_pending_quote(p_pool uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.pp_staff_guard();
  return (select pending_quote from public.private_pools where id = p_pool);
end $$;
revoke all on function public.pp_pending_quote(uuid) from public, anon;
grant execute on function public.pp_pending_quote(uuid) to authenticated, service_role;

-- the merchant's own private stock on hand (per product), for their Private stock page
create or replace function public.pp_my_private_stock()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('variant_id', v.id, 'model_no', v.model_no, 'title', p.title,
                                               'on_hand', coalesce(b.on_hand, 0), 'reserved', coalesce(b.reserved, 0)) order by p.title), '[]'::jsonb)
    from public.stock_owners so
    join public.dropship_variants v on v.private_owner_id = so.id and v.pool_kind = 'private'
    join public.dropship_products p on p.id = v.product_id
    left join lateral (select sum(on_hand_qty)::int on_hand, sum(reserved_qty)::int reserved from public.warehouse_stock_owners w
                        where w.item_id = v.item_id and w.owner_id = so.id) b on true
   where so.kind = 'merchant' and so.org_id = public.dropship_merchant_org()
$$;
revoke all on function public.pp_my_private_stock() from public, anon;
grant execute on function public.pp_my_private_stock() to authenticated, service_role;
