-- 298 · Stock pools, pass 2: request → quote (approval limits) → stock purchase invoice → title transfer → receive → publish,
-- private-pool order pricing (no product line), storage billing.
-- Builds on 297. Reuses: the Work queue (TS), request_approval / decide_approval (M177), issue_service_proforma +
-- pay_service_proforma (M272), get_dropship_publish_checklist / the publish GUC (M213/M292), ds_notify (M247), wh_staff_create_asn.

-- ───────── 1. request and quote fields ─────────
alter table public.private_pools add column if not exists assigned_to uuid references auth.users(id) on delete set null;
alter table public.private_pools add column if not exists due_at timestamptz not null default (now() + interval '2 days');
alter table public.private_pools add column if not exists storage_free_days integer check (storage_free_days is null or storage_free_days between 0 and 730);
alter table public.private_pools add column if not exists storage_terms text check (storage_terms is null or length(storage_terms) <= 1000);
alter table public.private_pools add column if not exists abandonment_clause text check (abandonment_clause is null or length(abandonment_clause) <= 2000);
alter table public.private_pools add column if not exists fee_version_id uuid references public.fee_versions(id) on delete restrict;
alter table public.private_pools add column if not exists quote_note text check (quote_note is null or length(quote_note) <= 2000);
alter table public.private_pools add column if not exists quoted_at timestamptz;
alter table public.private_pools add column if not exists quoted_by uuid references auth.users(id) on delete set null;
alter table public.private_pools add column if not exists approval_id uuid references public.approvals(id) on delete set null;
create index if not exists private_pools_assigned_idx on public.private_pools (assigned_to);
create index if not exists private_pools_quoted_by_idx on public.private_pools (quoted_by);
create index if not exists private_pools_approval_idx on public.private_pools (approval_id);
create index if not exists private_pools_fee_version_idx on public.private_pools (fee_version_id);
create index if not exists private_pools_due_idx on public.private_pools (status, due_at);

-- the merchant may request private dropshipping only while approved for dropshipping
create or replace function public.pp_request(p_sourcing_product uuid, p_qty integer, p_branding boolean, p_market text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.dropship_merchant_org();
  v_id uuid;
  v_code text;
  v_market text := nullif(upper(btrim(coalesce(p_market, ''))), '');
begin
  if v_org is null or not exists (select 1 from public.company_services cs where cs.org_id = v_org and cs.service = 'dropship' and cs.status = 'on') then
    raise exception 'NOT_APPROVED: Private dropshipping is for companies approved for dropshipping.';
  end if;
  perform public.assert_dropship_new_activity(v_org);
  if p_qty is null or p_qty < 1 or p_qty > 1000000 then raise exception 'INVALID_QTY: Enter the quantity you want (1 or more).'; end if;
  if v_market is not null and v_market !~ '^[A-Z]{2}$' then raise exception 'INVALID_MARKET: Choose the country you will sell in.'; end if;
  if not exists (select 1 from public.products p where p.id = p_sourcing_product) then raise exception 'NOT_FOUND: This product was not found.'; end if;
  insert into public.private_pools (merchant_id, sourcing_product_id, status, requested_qty, wants_branding, target_market, request_note, created_by)
  values (v_org, p_sourcing_product, 'requested', p_qty, coalesce(p_branding, false), v_market, nullif(btrim(coalesce(p_note, '')), ''), auth.uid())
  returning id, code into v_id, v_code;
  perform write_audit('private_pool.requested', 'private_pools', v_id::text, jsonb_build_object('qty', p_qty, 'branding', p_branding, 'market', v_market));
  perform public.staff_notify(null, 'admin', 'private_pool', 'Private dropshipping request ' || v_code,
    format('%s units requested%s.', p_qty, case when p_branding then ', with branding' else '' end), '/office/dropship/private-pools/' || v_id, 'private_pool', v_id::text, 'pp-req:' || v_id);
  return jsonb_build_object('ok', true, 'id', v_id, 'code', v_code);
end $$;
revoke all on function public.pp_request(uuid, integer, boolean, text, text) from public, anon;
grant execute on function public.pp_request(uuid, integer, boolean, text, text) to authenticated, service_role;

create or replace function public.pp_staff_guard()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not (auth.role() = 'service_role' or (auth.uid() is not null and public.is_staff() and not public.distributor_restricted()
          and public.dropship_can_edit(division_id_of('DS')))) then
    raise exception 'FORBIDDEN';
  end if;
end $$;
revoke all on function public.pp_staff_guard() from public, anon, authenticated;
grant execute on function public.pp_staff_guard() to service_role;

-- staff quote: unit cost at volume, total, storage terms + free period, the fee schedule in force, abandonment clause.
-- Above the account manager's limit it routes to the owner through request_approval (the existing mechanism).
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
revoke all on function public.pp_quote(uuid, bigint, integer, integer, text, text, text) from public, anon;
grant execute on function public.pp_quote(uuid, bigint, integer, integer, text, text, text) to authenticated, service_role;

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
revoke all on function public.pp_mark_quoted(uuid) from public, anon, authenticated;
grant execute on function public.pp_mark_quoted(uuid) to service_role;

-- a decision on the approval finishes the quote (approved → quoted and the merchant is told; declined → back to requested)
create or replace function public.pp_on_approval_decided()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.ref_type = 'private_pool' and new.status is distinct from old.status then
    if new.status = 'approved' then
      perform public.pp_mark_quoted(new.ref_id::uuid);
    elsif new.status in ('declined', 'rejected') then
      update public.private_pools set approval_id = null, updated_at = now() where id = new.ref_id::uuid and status = 'requested';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.pp_on_approval_decided() from public, anon, authenticated;
drop trigger if exists trg_pp_on_approval_decided on public.approvals;
create trigger trg_pp_on_approval_decided after update of status on public.approvals for each row execute function public.pp_on_approval_decided();

-- ───────── 2. accept → stock purchase invoice; paid → title transfers → the merchant owns the stock ─────────
create or replace function public.pp_accept_quote(p_pool uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.dropship_merchant_org();
  pp public.private_pools;
  v_sp uuid;
  v_doc_id uuid;
  v_claims text := current_setting('request.jwt.claims', true);
begin
  select * into pp from public.private_pools where id = p_pool for update;
  if pp.id is null or pp.merchant_id is distinct from v_org then raise exception 'NOT_FOUND: This request was not found.'; end if;
  if pp.status <> 'quoted' then raise exception 'NOT_QUOTED: There is no quote to accept yet.'; end if;
  if exists (select 1 from public.stock_purchases where private_pool_id = pp.id and paid_at is null) then
    raise exception 'ALREADY_ACCEPTED: The stock purchase invoice is already issued — pay it from Invoices.';
  end if;
  insert into public.stock_purchases (private_pool_id, merchant_id, qty, unit_cost_cents, total_cents)
  values (pp.id, pp.merchant_id, pp.agreed_qty, pp.agreed_unit_cost_cents, pp.agreed_qty::bigint * pp.agreed_unit_cost_cents)
  returning id into v_sp;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);   -- issuing the proforma is a system step of this acceptance
  v_doc_id := public.issue_service_proforma(pp.merchant_id, 'dropship', 'stock_purchase', v_sp::text, 'Private stock purchase ' || pp.code,
    jsonb_build_array(jsonb_build_object('description', format('Stock purchase: %s units for private pool %s (title passes to you on payment)', pp.agreed_qty, pp.code),
                                         'qty', pp.agreed_qty, 'unit_cents', pp.agreed_unit_cost_cents, 'amount_cents', pp.agreed_qty::bigint * pp.agreed_unit_cost_cents)), 'USD');
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  update public.stock_purchases set invoice_id = v_doc_id where id = v_sp;
  perform write_audit('private_pool.accepted', 'private_pools', pp.id::text, jsonb_build_object('stock_purchase', v_sp, 'invoice', v_doc_id));
  return jsonb_build_object('ok', true, 'stock_purchase_id', v_sp, 'invoice_id', v_doc_id,
    'invoice_number', (select number from public.documents where id = v_doc_id));
end $$;
revoke all on function public.pp_accept_quote(uuid) from public, anon;
grant execute on function public.pp_accept_quote(uuid) to authenticated, service_role;

create or replace function public.pp_on_purchase_paid()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  sp public.stock_purchases;
  pp public.private_pools;
begin
  if new.paid_cents >= new.amount_cents and coalesce(old.paid_cents, 0) < new.amount_cents then
    select * into sp from public.stock_purchases where invoice_id = new.id and paid_at is null for update;
    if sp.id is not null then
      -- cleared payment → paid, then title transfers, then the merchant becomes a stock owner. Nothing is ordered from the supplier before this.
      update public.stock_purchases set paid_at = now() where id = sp.id;
      update public.stock_purchases set title_transferred_at = now() where id = sp.id;
      insert into public.stock_owners (kind, org_id, display_name)
      select 'merchant', sp.merchant_id, left(coalesce((select name from public.organizations where id = sp.merchant_id), 'Merchant'), 160)
      on conflict do nothing;
      update public.private_pools set status = 'paid', updated_at = now() where id = sp.private_pool_id and status = 'quoted' returning * into pp;
      perform write_audit('private_pool.title_transferred', 'stock_purchases', sp.id::text, jsonb_build_object('invoice', new.id, 'pool', sp.private_pool_id));
      perform public.ds_notify(sp.merchant_id, null, 'Payment received — the stock is yours',
        'Title to the stock has passed to you. We order it now and tell you when it is counted into our warehouse.', '/account/dropship/private-stock', 'pp-paid:' || sp.id);
    end if;
  end if;
  return new;
end $$;
revoke all on function public.pp_on_purchase_paid() from public, anon, authenticated;
drop trigger if exists trg_pp_on_purchase_paid on public.documents;
create trigger trg_pp_on_purchase_paid after update of paid_cents on public.documents for each row execute function public.pp_on_purchase_paid();

-- staff: the private product (visible only to the merchant) is linked to the pool; its variant then sells only the merchant's units
create or replace function public.pp_attach_variant(p_pool uuid, p_variant uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  pp public.private_pools;
  v_owner uuid;
begin
  perform public.pp_staff_guard();
  select * into pp from public.private_pools where id = p_pool for update;
  if pp.id is null then raise exception 'NOT_FOUND'; end if;
  if pp.status not in ('paid', 'in_production', 'stocked') then raise exception 'NOT_PAID: link the product once the stock purchase is paid (title transferred)'; end if;
  select id into v_owner from public.stock_owners where kind = 'merchant' and org_id = pp.merchant_id;
  if v_owner is null then raise exception 'NO_TITLE: the merchant does not own stock yet'; end if;
  update public.dropship_variants set pool_kind = 'private', private_owner_id = v_owner where id = p_variant;
  update public.private_pools set variant_id = p_variant, updated_at = now() where id = pp.id;
  perform write_audit('private_pool.variant_attached', 'private_pools', pp.id::text, jsonb_build_object('variant', p_variant));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.pp_attach_variant(uuid, uuid) from public, anon;
grant execute on function public.pp_attach_variant(uuid, uuid) to authenticated, service_role;

create or replace function public.pp_set_status(p_pool uuid, p_status text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare pp public.private_pools;
begin
  perform public.pp_staff_guard();
  select * into pp from public.private_pools where id = p_pool for update;
  if pp.id is null then raise exception 'NOT_FOUND'; end if;
  if not ((pp.status = 'paid' and p_status = 'in_production') or (pp.status in ('stocked', 'in_production', 'paid') and p_status = 'closing')
          or (pp.status = 'closing' and p_status = 'closed') or (pp.status in ('requested', 'quoted') and p_status = 'closed')) then
    raise exception 'BAD_TRANSITION: % → % is not allowed', pp.status, p_status;
  end if;
  if p_status = 'closed' and pp.variant_id is not null and exists (
       select 1 from public.warehouse_stock_owners b join public.dropship_variants v on v.item_id = b.item_id
        where v.id = pp.variant_id and b.on_hand_qty > 0) then
    raise exception 'POOL_HAS_STOCK: units are still on hand — sell, return or dispose of them first';
  end if;
  update public.private_pools set status = p_status, closed_at = case when p_status = 'closed' then now() end, updated_at = now() where id = pp.id;
  perform write_audit('private_pool.status', 'private_pools', pp.id::text, jsonb_build_object('from', pp.status, 'to', p_status));
  return jsonb_build_object('ok', true, 'status', p_status);
end $$;
revoke all on function public.pp_set_status(uuid, text) from public, anon;
grant execute on function public.pp_set_status(uuid, text) to authenticated, service_role;

-- ───────── 3. receiving a merchant's stock ─────────
alter table public.wh_asns add column if not exists stock_owner_id uuid references public.stock_owners(id) on delete restrict;
create index if not exists wh_asns_stock_owner_idx on public.wh_asns (stock_owner_id);
grant select (stock_owner_id) on public.wh_asns to authenticated;

create or replace function public.wh_asn_owner_from_context()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.stock_owner_id is null then
    new.stock_owner_id := nullif(current_setting('octopus.asn_owner_id', true), '')::uuid;
  end if;
  if new.stock_owner_id is not null and new.org_id is not null then raise exception 'OWNER_CONFLICT: a 3PL client notice can''t also name a merchant owner'; end if;
  return new;
end $$;
revoke all on function public.wh_asn_owner_from_context() from public, anon, authenticated;
drop trigger if exists trg_wh_asn_owner on public.wh_asns;
create trigger trg_wh_asn_owner before insert on public.wh_asns for each row execute function public.wh_asn_owner_from_context();

-- each line's item must belong to the notice's owner: Octopus stock takes only public items, a merchant's notice only their private items
create or replace function public.wh_asn_line_owner_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  a public.wh_asns;
  v_expected uuid;
begin
  select * into a from public.wh_asns where id = new.asn_id;
  v_expected := coalesce(a.stock_owner_id, case when a.org_id is not null then public.stock_owner_for_client(a.org_id) end, public.stock_owner_octopus());
  if public.stock_item_owner(new.item_id) is distinct from v_expected then
    raise exception 'LINE_OWNER_MISMATCH: % belongs to %, not to the owner of this stock notice (%)', public.wh_item_label(new.item_id),
      (select display_name from public.stock_owners where id = public.stock_item_owner(new.item_id)), (select display_name from public.stock_owners where id = v_expected);
  end if;
  return new;
end $$;
revoke all on function public.wh_asn_line_owner_guard() from public, anon, authenticated;
drop trigger if exists trg_wh_asn_line_owner on public.wh_asn_lines;
create trigger trg_wh_asn_line_owner before insert or update of item_id on public.wh_asn_lines for each row execute function public.wh_asn_line_owner_guard();

create or replace function public.wh_stock_notice_owners()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.wh_can_any('receive') then raise exception 'FORBIDDEN'; end if;
  -- 3PL clients (by organisation) and, since 298, merchants who own private stock with an active pool (by stock owner)
  return coalesce((select jsonb_agg(x order by x ->> 'kind', x ->> 'name') from (
    select jsonb_build_object('kind', 'client', 'org_id', c.org_id, 'owner_id', null, 'name', o.name, 'preferred_warehouse', c.preferred_warehouse) x
      from public.wh_clients c join public.organizations o on o.id = c.org_id where c.status = 'active'
    union all
    select jsonb_build_object('kind', 'merchant', 'org_id', null, 'owner_id', so.id, 'name', so.display_name || ' (private stock)', 'preferred_warehouse', null)
      from public.stock_owners so
     where so.kind = 'merchant' and so.org_id is not null
       and exists (select 1 from public.private_pools pp where pp.merchant_id = so.org_id and pp.status in ('paid', 'in_production', 'stocked') and pp.variant_id is not null)) q), '[]'::jsonb);
end $$;

-- items a merchant owner can receive: their private variants
create or replace function public.wh_stock_item_search_owner(p_owner uuid, p_q text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_q text := btrim(coalesce(p_q, ''));
  v_like text;
begin
  if not public.wh_can_any('receive') then raise exception 'FORBIDDEN'; end if;
  if length(v_q) < 2 then return '[]'::jsonb; end if;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  return coalesce((select jsonb_agg(x order by x ->> 'model_no') from (
    select jsonb_build_object('item_id', v.item_id, 'sku_id', null, 'model_no', v.model_no, 'title', p.title, 'options', v.options, 'product_status', p.status) x
      from public.dropship_variants v join public.dropship_products p on p.id = v.product_id
     where v.pool_kind = 'private' and v.private_owner_id = p_owner and p.fulfilment_type = 'fast_ship'
       and (p.title ilike v_like or v.model_no ilike v_like or p.model_no ilike v_like)
     order by v.model_no limit 20) q), '[]'::jsonb);
end $$;
revoke all on function public.wh_stock_item_search_owner(uuid, text) from public, anon;
grant execute on function public.wh_stock_item_search_owner(uuid, text) to authenticated, service_role;

-- staff create a stock notice for a merchant's private stock (no 3PL client; the owner is recorded on the notice)
create or replace function public.wh_staff_create_owner_asn(p_warehouse text, p_owner uuid, p_supplier_ref text, p_expected_date date, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if not exists (select 1 from public.stock_owners where id = p_owner and kind = 'merchant') then raise exception 'NOT_A_MERCHANT_OWNER: choose a merchant who owns private stock'; end if;
  perform set_config('octopus.asn_owner_id', p_owner::text, true);
  v := public.wh_staff_create_asn(p_warehouse, null, p_supplier_ref, p_expected_date, p_lines);
  perform set_config('octopus.asn_owner_id', '', true);
  return v;
end $$;
revoke all on function public.wh_staff_create_owner_asn(text, uuid, text, date, jsonb) from public, anon;
grant execute on function public.wh_staff_create_owner_asn(text, uuid, text, date, jsonb) to authenticated, service_role;

-- ───────── 4. counted in → publish to the merchant's catalogue (only if the checklist passes) ─────────
create or replace function public.pp_on_private_stock_in()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  o public.stock_owners;
  v public.dropship_variants;
  p public.dropship_products;
  pp public.private_pools;
  chk jsonb;
  v_on integer;
begin
  if new.kind not in ('inbound', 'adjust_in') then return new; end if;
  select * into o from public.stock_owners where id = new.owner_id;
  if o.kind is distinct from 'merchant' then return new; end if;
  select * into v from public.dropship_variants where item_id = new.item_id and pool_kind = 'private';
  if v.id is null then return new; end if;
  select * into p from public.dropship_products where id = v.product_id;
  select * into pp from public.private_pools where variant_id = v.id and status in ('paid', 'in_production', 'stocked') order by created_at desc limit 1;
  if pp.id is not null and pp.status <> 'stocked' then
    update public.private_pools set status = 'stocked', storage_free_until = coalesce(storage_free_until, current_date + coalesce(storage_free_days, 0)), updated_at = now()
     where id = pp.id;
  end if;
  select coalesce(sum(on_hand_qty), 0) into v_on from public.warehouse_stock_owners where item_id = new.item_id and owner_id = new.owner_id;
  if p.status = 'draft' then
    chk := public.get_dropship_publish_checklist(p.id);
    if coalesce((chk ->> 'ready')::boolean, false) then
      perform set_config('octopus.publishing_dropship_product', 'true', true);
      update public.dropship_products set status = 'active', published_at = coalesce(published_at, now()), updated_at = now() where id = p.id;
      perform set_config('octopus.publishing_dropship_product', '', true);
      perform write_audit('dropship.product_published', 'dropship_product', p.id::text, jsonb_build_object('model_no', p.model_no, 'private_pool', pp.id, 'auto', true));
      perform public.ds_notify(o.org_id, null, 'Your private stock is live',
        format('%s units of %s are counted in and listed in your catalogue — only you can see and sell them.', v_on, p.title),
        '/account/dropship/catalogue', 'pp-live:' || p.id);
    else
      perform public.ds_notify(o.org_id, null, 'Your private stock arrived — listing not ready yet',
        format('%s units of %s are counted in. Before it can be listed: %s', v_on, p.title,
               (select string_agg(x, ' · ') from jsonb_array_elements_text(coalesce(chk -> 'blockers', '[]'::jsonb)) x)),
        '/account/dropship/private-stock', 'pp-blocked:' || p.id || ':' || current_date);
    end if;
  elsif p.status = 'active' then
    perform public.ds_notify(o.org_id, null, 'Private stock topped up', format('%s units of %s now on hand.', v_on, p.title), '/account/dropship/catalogue',
      'pp-topup:' || p.id || ':' || new.id);
  end if;
  return new;
end $$;
revoke all on function public.pp_on_private_stock_in() from public, anon, authenticated;
drop trigger if exists trg_pp_on_private_stock_in on public.warehouse_stock_movements;
create trigger trg_pp_on_private_stock_in after insert on public.warehouse_stock_movements for each row execute function public.pp_on_private_stock_in();

-- ───────── 5. private-pool order invoice: NO product line (the merchant already owns the goods) ─────────
-- the quote prices a private variant's product at 0 (see the replaced get_dropship_order_quote below), and the zero line never
-- reaches the invoice: not a product line at zero — absent
create or replace function public.ds_invoice_skip_zero_products()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.ref_type = 'store_order' and new.description like 'Products:%' and coalesce(new.amount_cents, 0) = 0 then
    return null;
  end if;
  return new;
end $$;
revoke all on function public.ds_invoice_skip_zero_products() from public, anon, authenticated;
drop trigger if exists trg_ds_invoice_skip_zero_products on public.invoice_lines;
create trigger trg_ds_invoice_skip_zero_products before insert on public.invoice_lines for each row execute function public.ds_invoice_skip_zero_products();

-- ───────── 6. storage: per owner volume, daily accrual after the free period, billed monthly ─────────
create table if not exists public.pp_storage_accruals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.stock_owners(id) on delete restrict,
  warehouse_id text not null references public.warehouses(code) on delete restrict,
  accrual_date date not null,
  cbm numeric(12,6) not null check (cbm >= 0),
  rate_cents_per_cbm_day bigint not null check (rate_cents_per_cbm_day >= 0),
  amount_cents bigint not null check (amount_cents >= 0),
  fee_version_id uuid references public.fee_versions(id) on delete restrict,
  billed_document_id uuid references public.documents(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (owner_id, warehouse_id, accrual_date)
);
create index if not exists pp_storage_accruals_bill_idx on public.pp_storage_accruals (owner_id, billed_document_id);
create index if not exists pp_storage_accruals_fee_idx on public.pp_storage_accruals (fee_version_id);
create index if not exists pp_storage_accruals_doc_idx on public.pp_storage_accruals (billed_document_id);
create index if not exists pp_storage_accruals_wh_idx on public.pp_storage_accruals (warehouse_id);
alter table public.pp_storage_accruals enable row level security;
drop policy if exists pp_storage_accruals_read on public.pp_storage_accruals;
create policy pp_storage_accruals_read on public.pp_storage_accruals for select to authenticated
  using ((public.is_staff() and not public.distributor_restricted())
         or exists (select 1 from public.stock_owners so where so.id = owner_id and so.org_id in (select public.my_org_ids())));
revoke all on public.pp_storage_accruals from public, anon, authenticated;
grant select on public.pp_storage_accruals to authenticated;
grant all on public.pp_storage_accruals to service_role;

-- one day's storage for every merchant owner: volume = on hand × box volume of each item, only for days after the pool's free period
create or replace function public.pp_storage_accrue(p_date date default (current_date - 1))
returns integer language plpgsql security definer set search_path = public as $$
declare
  fv public.fee_versions;
  n integer := 0;
begin
  select * into fv from public.fee_versions where status = 'active' order by created_at desc limit 1;
  if fv.id is null or fv.storage_per_cbm_day_cents is null then return 0; end if;   -- no rate set: nothing accrues
  insert into public.pp_storage_accruals (owner_id, warehouse_id, accrual_date, cbm, rate_cents_per_cbm_day, amount_cents, fee_version_id)
  select b.owner_id, b.warehouse_id, p_date, q.cbm, fv.storage_per_cbm_day_cents, round(q.cbm * fv.storage_per_cbm_day_cents)::bigint, fv.id
    from (select distinct owner_id, warehouse_id from public.warehouse_stock_owners) b
    cross join lateral (
      select coalesce(sum(s.on_hand_qty * (coalesce(im.box_l_cm, 0) * coalesce(im.box_w_cm, 0) * coalesce(im.box_h_cm, 0)) / 1000000.0), 0)::numeric(12,6) cbm
        from public.warehouse_stock_owners s
        join public.item_master im on im.id = s.item_id
        left join public.dropship_variants v on v.item_id = s.item_id
        left join lateral (select max(pp.storage_free_until) fu from public.private_pools pp where pp.variant_id = v.id) f on true
       where s.owner_id = b.owner_id and s.warehouse_id = b.warehouse_id and s.on_hand_qty > 0
         and (f.fu is null or p_date > f.fu)) q
   where exists (select 1 from public.stock_owners so where so.id = b.owner_id and so.kind = 'merchant')
     and q.cbm > 0
  on conflict (owner_id, warehouse_id, accrual_date) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.pp_storage_accrue(date) from public, anon, authenticated;
grant execute on function public.pp_storage_accrue(date) to service_role;

-- the month's storage per merchant on one fee invoice (a proforma paid from Invoices, like other service fees)
create or replace function public.pp_storage_bill(p_month date default (date_trunc('month', current_date) - interval '1 month')::date)
returns integer language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_id uuid;
  v_claims text := current_setting('request.jwt.claims', true);
  n integer := 0;
  v_from date := date_trunc('month', p_month)::date;
  v_to date := (date_trunc('month', p_month) + interval '1 month')::date;
begin
  for r in select a.owner_id, so.org_id, sum(a.amount_cents) amt, sum(a.cbm) cbm_days, count(distinct a.accrual_date) days
             from public.pp_storage_accruals a join public.stock_owners so on so.id = a.owner_id
            where a.accrual_date >= v_from and a.accrual_date < v_to and a.billed_document_id is null and so.org_id is not null
            group by a.owner_id, so.org_id having sum(a.amount_cents) > 0 loop
    perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
    v_id := public.issue_service_proforma(r.org_id, 'dropship', 'private_storage', r.owner_id::text || ':' || to_char(v_from, 'YYYY-MM'),
      'Private stock storage ' || to_char(v_from, 'Mon YYYY'),
      jsonb_build_array(jsonb_build_object('description', format('Storage of your private stock, %s: %s m³·days after the free period', to_char(v_from, 'Mon YYYY'), round(r.cbm_days, 3)),
                                           'qty', 1, 'amount_cents', r.amt)), 'USD');
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    update public.pp_storage_accruals set billed_document_id = v_id
     where owner_id = r.owner_id and accrual_date >= v_from and accrual_date < v_to and billed_document_id is null;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.pp_storage_bill(date) from public, anon, authenticated;
grant execute on function public.pp_storage_bill(date) to service_role;

create or replace function public.job_pp_storage()
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.pp_storage_accrue(current_date - 1);
  if extract(day from current_date) = 1 then perform public.pp_storage_bill(); end if;
end $$;
revoke all on function public.job_pp_storage() from public, anon, authenticated;
grant execute on function public.job_pp_storage() to service_role;

do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-private-storage') then perform cron.unschedule('octopus-private-storage'); end if;
    perform cron.schedule('octopus-private-storage', '20 1 * * *', 'select public.job_pp_storage()');
  end if;
end $$;


-- ───────── 7. replaced functions (latest text + the 298 change, marked) ─────────
CREATE OR REPLACE FUNCTION public.get_dropship_order_quote(p_lines jsonb, p_country text, p_method text, p_incoterm text DEFAULT 'DDP'::text, p_buyer_currency text DEFAULT 'USD'::text, p_fx_rate_to_usd numeric DEFAULT NULL::numeric, p_quote_mode text DEFAULT 'order'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (v_uid is not null and is_staff() and not distributor_restricted());
  v_org uuid;
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_method text := lower(btrim(coalesce(p_method, '')));
  v_incoterm text := upper(btrim(coalesce(p_incoterm, 'DDP')));
  v_buyer_currency text := upper(btrim(coalesce(p_buyer_currency, 'USD')));
  v_quote_mode text := lower(btrim(coalesce(p_quote_mode, 'order')));
  v_fx numeric;
  v_rc public.shipping_rate_cards;
  v_fv public.fee_versions;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_im public.item_master;
  v_route public.dropship_routes;
  v_qty integer;
  v_total_qty integer := 0;
  v_sum_actual_weight_g bigint := 0;
  v_sum_box_volume_cm3 numeric := 0;
  v_combined_vol_g bigint := 0;
  v_raw_parcel_weight_g bigint := 0;
  v_billed_weight_g integer;
  v_tier_cents bigint;
  v_unit_prod_cents bigint;
  v_line_prod_cents bigint;
  v_product_cents bigint := 0;
  v_line_buyer_minor bigint;
  v_line_declared_usd_cents bigint;
  v_declared_value_usd_cents bigint := 0;
  v_all_buyer_prices_supplied boolean := true;
  v_duty_lines jsonb := '[]'::jsonb;
  v_dl_elem jsonb;
  v_elem_decl bigint;
  v_processing_cents bigint;
  v_shipping_cents bigint;
  v_duty_lookup jsonb;
  v_duty_ver_id uuid := null;
  v_duties_known boolean := true;
  v_duties_cents bigint := 0;
  v_duties_status text;
  v_duty_bp integer;
  v_tax_bp integer;
  v_de_min integer;
  v_de_min_applies text;
  -- DS16
  v_rule jsonb;
  v_ddp_forced boolean := false;
  v_ship_cost_cents bigint;
  v_markup_pct numeric := public.ds16_shipping_markup_pct();
  -- C0: the declared value is only ever what the buyer paid; estimates use a separate duty basis
  v_basis_cents bigint;
  v_basis_total bigint := 0;
  v_buyer_price_missing boolean := false;
begin
  if not v_is_staff then
    v_org := dropship_merchant_org();
    if v_uid is null or v_org is null then
      raise exception 'DROPSHIP_NOT_ENABLED';
    end if;
    if not exists (select 1 from public.dropship_markets m where m.org_id = v_org and m.country = v_country) then
      return jsonb_build_object('ok', false, 'code', 'MARKET_NOT_ENABLED', 'message', 'Destination country is not in your selling countries');
    end if;
  end if;

  if v_country !~ '^[A-Z]{2}$'
     or v_method not in ('economy', 'standard', 'express')
     or v_incoterm not in ('DDP', 'DAP')
     or v_quote_mode not in ('catalogue', 'order')
     or v_buyer_currency !~ '^[A-Z]{3}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'Invalid country, shipping method, incoterm, currency, or quote mode');
  end if;

  -- DS16 (owner 26 Nov): countries sold duties-paid only (US) are always quoted DDP
  v_rule := public.ds16_country_rule(v_country);
  if v_rule ->> 'incoterm' = 'DDP' and v_incoterm = 'DAP' then
    v_incoterm := 'DDP';
    v_ddp_forced := true;
  end if;

  if v_buyer_currency <> 'USD' and (p_fx_rate_to_usd is null or p_fx_rate_to_usd <= 0) then
    return jsonb_build_object('ok', false, 'code', 'FX_RATE_REQUIRED', 'message', 'Locked FX rate to USD is required when buyer currency is not USD');
  end if;
  if p_fx_rate_to_usd is not null and p_fx_rate_to_usd <= 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_FX_RATE', 'message', 'FX rate to USD must be > 0');
  end if;
  v_fx := case
    when v_buyer_currency = 'USD' then coalesce(p_fx_rate_to_usd, 1.0)
    else p_fx_rate_to_usd
  end;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_LINES', 'message', 'At least one order line is required');
  end if;

  select *
    into v_rc
    from public.shipping_rate_cards rc
   where rc.active
     and rc.country = v_country
     and rc.method = v_method
   order by rc.base_cents asc, rc.created_at desc
   limit 1;

  if v_rc.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_RATE_SET', 'message', 'No rate set');
  end if;

  select *
    into v_fv
    from public.fee_versions
   where status = 'active'
   limit 1;

  if v_fv.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule');
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::int, 0);
    if v_qty <= 0 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1');
    end if;

    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    if v_var.id is null then
      return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found');
    end if;

    select * into v_prod from public.dropship_products where id = v_var.product_id;
    if v_prod.id is null
       or (
         not v_is_staff
         and (
           v_prod.status <> 'active'
           or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org)
           or not public.dropship_product_supplier_eligible(v_prod)
         )
       ) then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'Product is not available');
    end if;

    select * into v_im from public.item_master where id = v_var.item_id;
    if public.calc_billed_weight_g(v_im.id, v_rc.volumetric_divisor, v_rc.step_g) is null then
      return jsonb_build_object(
        'ok', false,
        'code', 'WEIGHT_SIZE_MISSING',
        'needs_data', true,
        'message', 'Weight/size missing'
      );
    end if;

    if (v_im.has_battery and not v_rc.allows_battery)
       or (v_im.has_liquid and not v_rc.allows_liquid)
       or (v_im.has_magnet and not v_rc.allows_magnet)
       or (v_im.has_powder and not v_rc.allows_powder) then
      return jsonb_build_object('ok', false, 'code', 'RESTRICTED_ITEM', 'message', 'Selected shipping method does not support this item');
    end if;

    v_sum_actual_weight_g := v_sum_actual_weight_g + (v_im.weight_g::bigint * v_qty::bigint);
    v_sum_box_volume_cm3 := v_sum_box_volume_cm3 + ((v_im.box_l_cm * v_im.box_w_cm * v_im.box_h_cm) * v_qty::numeric);
    v_total_qty := v_total_qty + v_qty;

    v_tier_cents := null;
    select t.unit_price_cents
      into v_tier_cents
      from public.dropship_price_tiers t
     where t.product_id = v_prod.id
       and t.min_qty <= v_qty
     order by t.min_qty desc
     limit 1;

    if v_tier_cents is not null then
      v_unit_prod_cents := greatest(0, v_tier_cents + v_var.price_adjust_cents);
    elsif v_prod.product_price_cents is not null then
      v_unit_prod_cents := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
    else
      select * into v_route
        from public.dropship_routes r
       where r.product_id = v_prod.id
         and r.destination_country = v_country
         and r.shipping_method = v_method
         and r.is_active
       limit 1;
      if v_route.id is null then
        return jsonb_build_object('ok', false, 'code', 'NO_PRODUCT_PRICE', 'message', 'No product price set for this destination');
      end if;
      v_unit_prod_cents := greatest(0, (v_route.landed_price_cents - v_route.est_shipping_cents - v_route.est_duties_cents) + v_var.price_adjust_cents);
    end if;

    -- 298: a private-pool variant sells stock the merchant already owns — no product charge
    if v_var.pool_kind = 'private' then
      v_unit_prod_cents := 0;
    end if;

    v_line_prod_cents := v_unit_prod_cents * v_qty::bigint;
    v_product_cents := v_product_cents + v_line_prod_cents;

    if v_quote_mode = 'catalogue' then
      -- C0: a catalogue quote is an ESTIMATE with no declared value (the product price is the merchant's cost, never a customs value)
      v_all_buyer_prices_supplied := false;
      v_line_declared_usd_cents := null;
    elsif (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
      v_line_buyer_minor := (v_line ->> 'buyer_paid_cents')::bigint;
      if v_line_buyer_minor < 0 then
        return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_paid_cents must be >= 0');
      end if;
      v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
    elsif (v_line ? 'buyer_unit_price_cents') and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb then
      v_line_buyer_minor := (v_line ->> 'buyer_unit_price_cents')::bigint * v_qty::bigint;
      if v_line_buyer_minor < 0 then
        return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_unit_price_cents must be >= 0');
      end if;
      v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
    else
      -- C0: no buyer price → no declared value (never the cost price); create_dropship_store_order refuses such a line
      v_all_buyer_prices_supplied := false;
      v_buyer_price_missing := true;
      v_line_declared_usd_cents := null;
    end if;

    -- the duty ESTIMATE basis: what the buyer paid when known, otherwise the product price (estimate only, never declared)
    v_basis_cents := coalesce(v_line_declared_usd_cents, v_line_prod_cents);
    v_basis_total := v_basis_total + v_basis_cents;
    v_declared_value_usd_cents := v_declared_value_usd_cents + coalesce(v_line_declared_usd_cents, 0);
    v_duty_lines := v_duty_lines || jsonb_build_array(
      jsonb_build_object('hs_code', v_im.hs_code, 'declared_usd_cents', v_basis_cents)
    );
  end loop;

  v_combined_vol_g := ceil((v_sum_box_volume_cm3 / v_rc.volumetric_divisor) * 1000.0)::bigint;
  v_raw_parcel_weight_g := greatest(v_sum_actual_weight_g, v_combined_vol_g);
  v_billed_weight_g := (ceil(v_raw_parcel_weight_g::numeric / v_rc.step_g::numeric)::integer * v_rc.step_g);
  if v_billed_weight_g > v_rc.max_weight_g then
    return jsonb_build_object('ok', false, 'code', 'MAX_WEIGHT_EXCEEDED', 'message', 'Order exceeds maximum weight for this shipping method');
  end if;

  v_processing_cents := v_fv.pick_pack_first_cents
    + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents)
    + v_fv.packaging_cents;

  v_shipping_cents := v_rc.base_cents
    + ((v_billed_weight_g / v_rc.step_g)::bigint * v_rc.per_100g_cents);
  -- EA-1: carrier fuel surcharge on the shipping line (0 unless the rate card sets one)
  v_shipping_cents := v_shipping_cents + round(v_shipping_cents::numeric * coalesce(v_rc.fuel_surcharge_bp, 0) / 10000.0)::bigint;
  -- DS16: rate cards are carrier cost; the merchant's shipping line = cost × (1 + dropship.shipping_markup_pct), integer cents, half-up
  v_ship_cost_cents := v_shipping_cents;
  v_shipping_cents := round(v_ship_cost_cents::numeric * (100 + v_markup_pct) / 100.0)::bigint;

  if v_incoterm = 'DAP' then
    v_duties_known := true;
    v_duties_cents := 0;
    v_duties_status := 'known';
  else
    for v_dl_elem in select * from jsonb_array_elements(v_duty_lines) loop
      v_duty_lookup := public.lookup_duty_rate(v_country, v_dl_elem ->> 'hs_code');
      if v_duty_lookup is null then
        v_duties_known := false;
        v_duties_cents := null;
        exit;
      end if;
      v_duty_ver_id := (v_duty_lookup ->> 'duty_rate_version_id')::uuid;
      v_duty_bp := (v_duty_lookup ->> 'duty_bp')::int;
      v_tax_bp := (v_duty_lookup ->> 'tax_bp')::int;
      v_de_min := (v_duty_lookup ->> 'de_minimis_cents')::int;
      v_de_min_applies := coalesce(v_duty_lookup ->> 'de_minimis_applies_to', 'duty');
      -- DS16: a country rule with de_minimis_cents (US: 0) caps the duty table's de minimis
      if v_rule ? 'de_minimis_cents' and jsonb_typeof(v_rule -> 'de_minimis_cents') = 'number' then
        v_de_min := least(coalesce(v_de_min, 0), (v_rule ->> 'de_minimis_cents')::int);
      end if;
      v_elem_decl := (v_dl_elem ->> 'declared_usd_cents')::bigint;
      if v_basis_total <= v_de_min then
        if v_de_min_applies = 'duty_and_tax' then
          v_duties_cents := v_duties_cents + 0;
        else
          v_duties_cents := v_duties_cents + round(v_elem_decl::numeric * v_tax_bp::numeric / 10000.0)::bigint;
        end if;
      else
        v_duties_cents := v_duties_cents + round(v_elem_decl::numeric * (v_duty_bp + v_tax_bp)::numeric / 10000.0)::bigint;
      end if;
    end loop;

    if not v_duties_known then
      v_duties_status := 'not_known_yet';
    elsif v_quote_mode = 'catalogue' or not v_all_buyer_prices_supplied then
      v_duties_status := 'estimate';
    else
      v_duties_status := 'known';
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'country', v_country,
    'shipping_method', v_method,
    'incoterm', v_incoterm,
    'ddp_only', v_ddp_forced or coalesce(v_rule ->> 'incoterm' = 'DDP', false),
    'total_qty', v_total_qty,
    'actual_weight_g', v_sum_actual_weight_g,
    'volumetric_weight_g', v_combined_vol_g,
    'billed_weight_g', v_billed_weight_g,
    'days_min', v_rc.days_min,
    'days_max', v_rc.days_max,
    'product_cents', v_product_cents,
    'processing_cents', v_processing_cents,
    'shipping_cents', v_shipping_cents,
    'fuel_surcharge_bp', coalesce(v_rc.fuel_surcharge_bp, 0),
    -- remote-area fee depends on the buyer postcode (Release 3): only say it may apply, never guess an amount
    'remote_area_fee_may_apply', coalesce(v_rc.remote_area_fee_cents, 0) > 0,
    'declared_value_usd_cents', case when v_quote_mode = 'catalogue' or v_buyer_price_missing then null else v_declared_value_usd_cents end,
    'duty_estimate_basis_usd_cents', v_basis_total,
    'buyer_price_missing', v_quote_mode = 'order' and v_buyer_price_missing,
    'duty_basis', case
      when v_quote_mode = 'catalogue' or not v_all_buyer_prices_supplied then 'product_price'
      else 'buyer_paid_price_usd'
    end,
    'duties_cents', v_duties_cents,
    'duties_status', v_duties_status,
    'duties_label', case
      when v_incoterm = 'DAP' then 'Duties paid by buyer'
      when v_duties_known then null
      else 'not known yet'
    end,
    'total_known_cents', v_product_cents + v_processing_cents + v_shipping_cents + coalesce(v_duties_cents, 0),
    'total_cents', case
      when v_duties_known then v_product_cents + v_processing_cents + v_shipping_cents + v_duties_cents
      else null
    end,
    'version_ids', jsonb_build_object(
      'shipping_rate_card_id', v_rc.id,
      'fee_version_id', v_fv.id,
      'duty_rate_version_id', v_duty_ver_id
    )
  ) || case when v_is_staff
            -- staff only: the carrier cost behind the merchant's shipping line (merchants never see cost or markup)
            then jsonb_build_object('shipping_cost_cents', v_ship_cost_cents, 'shipping_markup_pct', v_markup_pct)
            else '{}'::jsonb end;
end $function$;

create or replace function public.wh_count_sheet(p_ref text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.wh_asns;
begin
  if not (auth.uid() is not null and is_staff() and not distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  select * into v from public.wh_asns where code = upper(btrim(coalesce(p_ref, ''))) or id::text = btrim(coalesce(p_ref, ''));
  if v.id is null or not public.wh_sees(v.warehouse_code) then raise exception 'NOT_FOUND'; end if;
  if not public.wh_can('receive', v.warehouse_code) then raise exception 'FORBIDDEN'; end if;
  -- BLIND: no expected quantity and no earlier count's figure leave the database — only who counted and when
  return jsonb_build_object(
    'me', auth.uid(),
    'asn', jsonb_build_object('id', v.id, 'code', v.code, 'warehouse_code', v.warehouse_code, 'status', v.status,
             'supplier_ref', v.supplier_ref, 'expected_date', v.expected_date, 'cartons', v.cartons, 'pallets', v.pallets,
             'owner', case when v.stock_owner_id is not null then (select display_name || ' (private stock)' from public.stock_owners where id = v.stock_owner_id)
                          when v.org_id is null then 'Octopus stock' else (select name from public.organizations where id = v.org_id) end),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id, 'item', public.wh_item_label(l.item_id), 'cartons', l.cartons, 'status', l.status,
               'product', (select jsonb_build_object('model_no', dv.model_no, 'title', dp.title, 'options', dv.options)
                             from public.dropship_variants dv join public.dropship_products dp on dp.id = dv.product_id
                            where dv.item_id = l.item_id limit 1),
               'needs', case l.status when 'pending' then 'count' when 'counted' then 'recount' end,
               'counts', coalesce((select jsonb_agg(jsonb_build_object('pass', c.pass, 'by', c.counted_by, 'by_name', pr.full_name, 'at', c.created_at) order by c.pass)
                                     from public.wh_counts c left join public.profiles pr on pr.id = c.counted_by where c.line_id = l.id), '[]'::jsonb),
               'lot', (select jsonb_build_object('code', t.lot_code, 'status', t.status) from public.wh_lots t where t.asn_line_id = l.id))
             order by l.id)
        from public.wh_asn_lines l where l.asn_id = v.id), '[]'::jsonb));
end $$;

create or replace function public.wh_stock_item_search(p_org uuid, p_q text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_q text := btrim(coalesce(p_q, ''));
  v_like text;
begin
  if not public.wh_can_any('receive') then raise exception 'FORBIDDEN'; end if;
  if length(v_q) < 2 then return '[]'::jsonb; end if;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  if p_org is null then
    -- Octopus stock: our own warehouse stock = Fast ship dropship variants
    return coalesce((select jsonb_agg(x order by x ->> 'model_no') from (
      select jsonb_build_object('item_id', v.item_id, 'sku_id', null, 'model_no', v.model_no, 'title', p.title, 'options', v.options,
                                'product_status', p.status) x
        from public.dropship_variants v join public.dropship_products p on p.id = v.product_id
       where p.fulfilment_type = 'fast_ship' and v.pool_kind = 'public'   -- 298: a merchant's private items are received under that merchant
         and (p.title ilike v_like or v.model_no ilike v_like or p.model_no ilike v_like)
       order by v.model_no limit 20) q), '[]'::jsonb);
  end if;
  if not exists (select 1 from public.wh_clients c where c.org_id = p_org and c.status = 'active') then raise exception 'NOT_A_CLIENT: this company is not an active 3PL client'; end if;
  return coalesce((select jsonb_agg(x order by x ->> 'model_no') from (
    select jsonb_build_object('item_id', k.item_id, 'sku_id', k.id, 'model_no', k.sku, 'title', k.name, 'options', null, 'barcode', k.barcode) x
      from public.wh_client_skus k
     where k.org_id = p_org and k.status = 'active' and (k.sku ilike v_like or k.name ilike v_like or k.barcode = v_q)
     order by k.sku limit 20) q), '[]'::jsonb);
end $$;
