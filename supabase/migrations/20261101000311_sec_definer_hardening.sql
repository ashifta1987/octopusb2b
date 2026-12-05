-- 311 · Phase 0A · W1 privileged SECURITY DEFINER hardening, site_settings exposure & legacy anon grants.
--
-- Covers:
--   - SEC-001: revoke public/anon/authenticated EXECUTE on setting(), setting_bool(), compute_uae_vat(),
--              is_uae_vat_entity(), uae_vat_json() (all DB callers are SECURITY DEFINER owned by postgres).
--   - DS-007:  get_dropship_variant_stock() strips sellable_qty for non-staff callers and enforces
--              dropship_merchant_org() + ds_product_visible().
--   - SEC-006: mark pricing.default_markup_pct, demo_wipe, shipping.carrier_public_label as is_public = false
--              in site_settings (DB part only; staff still read via settings_public_read).
--   - SEC-012: revoke anon/authenticated table grants on 4 RLS-enabled 0-policy tables (_migrations,
--              dropship_compliance_requests, freed_supplier_codes, idempotency_keys) and prune legacy
--              anon EXECUTE grants on internal/account helpers (storage.objects RLS policies untouched per Rule 5).
--   - Dynamic probe confirmed vulnerabilities:
--       * Close internal-only SECURITY DEFINER helpers to service_role only (process_dropship_domain_events,
--         protection_hold_account, vat_output_account, user_is_staff, product_submit_blocker,
--         brand_project_paid, tk_fee_is_paid, ds_product_delete_blockers, calc_billed_weight_g,
--         resolve_dropship_status_mapping, stock_owner_octopus, payment_division_for_service,
--         next_dropship_import_job_code, next_ds_product_model_no, next_store_order_number,
--         dropship_feature_on, dropship_product_supplier_eligible, pool_setting_int, pool_unit_price,
--         current_legal_entity_id, and the 12 division_of_* trigger helpers).
--       * Add staff/permission guards to staff-UI-called RPCs (fee_other_approvers, backup_overdue,
--         product_publish_blocker, tk_deposit_pct, tk_am_waiver_threshold_cents, tk_passport_retention_days).

-- ── 1. SEC-001 · Close internal settings & UAE VAT helpers to service_role only ──
revoke all on function public.setting(text) from public, anon, authenticated;
grant execute on function public.setting(text) to service_role;

revoke all on function public.setting_bool(text) from public, anon, authenticated;
grant execute on function public.setting_bool(text) to service_role;

revoke all on function public.compute_uae_vat(uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function public.compute_uae_vat(uuid, uuid, bigint) to service_role;

revoke all on function public.is_uae_vat_entity(uuid) from public, anon, authenticated;
grant execute on function public.is_uae_vat_entity(uuid) to service_role;

revoke all on function public.uae_vat_json(uuid, bigint, integer, bigint, text) from public, anon, authenticated;
grant execute on function public.uae_vat_json(uuid, bigint, integer, bigint, text) to service_role;

-- ── 2. DS-007 · Strip sellable_qty and enforce merchant visibility on get_dropship_variant_stock ──
create or replace function public.get_dropship_variant_stock(
  p_variant_id uuid,
  p_warehouse_id text default default_warehouse_code()
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_wh text := coalesce(nullif(btrim(p_warehouse_id), ''), public.default_warehouse_code());
  v_ws public.warehouse_stock;
  v_sp public.supplier_products;
  v_avail integer;
  v_sell integer;
  v_status text;
  v_org uuid;
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (auth.uid() is not null and is_staff() and not distributor_restricted());
begin
  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then
    return null;
  end if;
  select * into v_prod from public.dropship_products where id = v_var.product_id;
  if not v_is_staff then
    v_org := public.dropship_merchant_org();
    if v_org is null or not public.ds_product_visible(v_prod, v_org) then
      return null;
    end if;
  end if;
  v_sell := public.ds_variant_sellable_qty(p_variant_id, v_wh);
  -- the label merchants (catalogue, store pushes, stock sync) see comes from the sellable figure, for everyone
  v_status := case
    when v_sell is null then 'in_stock'
    when v_sell <= 0 then 'out'
    when v_sell <= 10 then 'low'
    else 'in_stock'
  end;

  if v_prod.fulfilment_type = 'fast_ship' then
    if v_is_staff then
      select * into v_ws from public.warehouse_stock where warehouse_id = v_wh and item_id = v_var.item_id;
      v_avail := greatest(0, coalesce(v_ws.on_hand_qty, 0) - coalesce(v_ws.reserved_qty, 0));
      return jsonb_build_object(
        'fulfilment_type', 'fast_ship',
        'stock_tracked', true,
        'stock_status', v_status,
        'available_qty', v_avail,
        'on_hand_qty', coalesce(v_ws.on_hand_qty, 0),
        'reserved_qty', coalesce(v_ws.reserved_qty, 0),
        'buffer_qty', v_var.buffer_qty,
        'sellable_qty', v_sell,
        'count_pending', exists (select 1 from public.wh_stock_counts c where c.warehouse_code = v_wh and c.item_id = v_var.item_id and c.status = 'pending')
      );
    end if;
    -- DS-007: merchants see stock labels only — never integer quantities
    return jsonb_build_object('stock_tracked', true, 'stock_status', v_status);
  else
    if v_var.supplier_product_id is not null then
      select * into v_sp from public.supplier_products where id = v_var.supplier_product_id;
    end if;
    if v_is_staff then
      return jsonb_build_object(
        'fulfilment_type', 'extended_catalog',
        'stock_tracked', v_sp.stock_qty is not null,
        'stock_status', v_status,
        'stock_qty', v_sp.stock_qty,
        'stock_updated_at', v_sp.stock_updated_at,
        'buffer_qty', v_var.buffer_qty,
        'sellable_qty', v_sell
      );
    end if;
    -- DS-007: merchants see stock labels only — never integer quantities
    return jsonb_build_object('stock_tracked', v_sp.stock_qty is not null, 'stock_status', v_status);
  end if;
end $function$;

revoke all on function public.get_dropship_variant_stock(uuid, text) from public, anon;
grant execute on function public.get_dropship_variant_stock(uuid, text) to authenticated, service_role;

-- ── 3. SEC-006 · Hide sensitive/white-label site_settings rows from public/anon reads ──
update public.site_settings
   set is_public = false
 where key in ('pricing.default_markup_pct', 'demo_wipe', 'shipping.carrier_public_label')
   and is_public = true;

-- ── 4. Close internal-only SECURITY DEFINER helpers discovered by probe & inventory ──
revoke all on function public.process_dropship_domain_events(integer) from public, anon, authenticated;
grant execute on function public.process_dropship_domain_events(integer) to service_role;

revoke all on function public.protection_hold_account(uuid, text) from public, anon, authenticated;
grant execute on function public.protection_hold_account(uuid, text) to service_role;

revoke all on function public.vat_output_account(text) from public, anon, authenticated;
grant execute on function public.vat_output_account(text) to service_role;

revoke all on function public.user_is_staff(uuid) from public, anon, authenticated;
grant execute on function public.user_is_staff(uuid) to service_role;

revoke all on function public.product_submit_blocker(uuid) from public, anon, authenticated;
grant execute on function public.product_submit_blocker(uuid) to service_role;

revoke all on function public.brand_project_paid(uuid) from public, anon, authenticated;
grant execute on function public.brand_project_paid(uuid) to service_role;

revoke all on function public.tk_fee_is_paid(uuid) from public, anon, authenticated;
grant execute on function public.tk_fee_is_paid(uuid) to service_role;

revoke all on function public.ds_product_delete_blockers(uuid) from public, anon, authenticated;
grant execute on function public.ds_product_delete_blockers(uuid) to service_role;

revoke all on function public.calc_billed_weight_g(uuid, numeric, integer) from public, anon, authenticated;
grant execute on function public.calc_billed_weight_g(uuid, numeric, integer) to service_role;

revoke all on function public.resolve_dropship_status_mapping(text, text) from public, anon, authenticated;
grant execute on function public.resolve_dropship_status_mapping(text, text) to service_role;

revoke all on function public.stock_owner_octopus() from public, anon, authenticated;
grant execute on function public.stock_owner_octopus() to service_role;

revoke all on function public.payment_division_for_service(text, uuid) from public, anon, authenticated;
grant execute on function public.payment_division_for_service(text, uuid) to service_role;

revoke all on function public.next_dropship_import_job_code() from public, anon, authenticated;
grant execute on function public.next_dropship_import_job_code() to service_role;

revoke all on function public.next_ds_product_model_no() from public, anon, authenticated;
grant execute on function public.next_ds_product_model_no() to service_role;

revoke all on function public.next_store_order_number() from public, anon, authenticated;
grant execute on function public.next_store_order_number() to service_role;

revoke all on function public.dropship_feature_on(text) from public, anon, authenticated;
grant execute on function public.dropship_feature_on(text) to service_role;

revoke all on function public.dropship_product_supplier_eligible(public.dropship_products) from public, anon, authenticated;
grant execute on function public.dropship_product_supplier_eligible(public.dropship_products) to service_role;

revoke all on function public.pool_setting_int(text, integer) from public, anon, authenticated;
grant execute on function public.pool_setting_int(text, integer) to service_role;

revoke all on function public.pool_unit_price(uuid, integer, text, uuid) from public, anon, authenticated;
grant execute on function public.pool_unit_price(uuid, integer, text, uuid) to service_role;

revoke all on function public.current_legal_entity_id(timestamp with time zone) from public, anon, authenticated;
grant execute on function public.current_legal_entity_id(timestamp with time zone) to service_role;

revoke all on function public.division_of_audit(public.audit_log) from public, anon, authenticated;
grant execute on function public.division_of_audit(public.audit_log) to service_role;

revoke all on function public.division_of_document(public.documents) from public, anon, authenticated;
grant execute on function public.division_of_document(public.documents) to service_role;

revoke all on function public.division_of_journal(public.journals) from public, anon, authenticated;
grant execute on function public.division_of_journal(public.journals) to service_role;

revoke all on function public.division_of_notification(public.notifications) from public, anon, authenticated;
grant execute on function public.division_of_notification(public.notifications) to service_role;

revoke all on function public.division_of_order(public.orders) from public, anon, authenticated;
grant execute on function public.division_of_order(public.orders) to service_role;

revoke all on function public.division_of_payment(public.payments) from public, anon, authenticated;
grant execute on function public.division_of_payment(public.payments) to service_role;

revoke all on function public.division_of_proforma(public.proforma_invoices) from public, anon, authenticated;
grant execute on function public.division_of_proforma(public.proforma_invoices) to service_role;

revoke all on function public.division_of_quote(public.quotes) from public, anon, authenticated;
grant execute on function public.division_of_quote(public.quotes) to service_role;

revoke all on function public.division_of_rfq(public.rfqs) from public, anon, authenticated;
grant execute on function public.division_of_rfq(public.rfqs) to service_role;

revoke all on function public.division_of_service_request(public.service_requests) from public, anon, authenticated;
grant execute on function public.division_of_service_request(public.service_requests) to service_role;

revoke all on function public.division_of_shipment(public.shipments) from public, anon, authenticated;
grant execute on function public.division_of_shipment(public.shipments) to service_role;

revoke all on function public.division_of_wallet_hold(public.wallet_holds) from public, anon, authenticated;
grant execute on function public.division_of_wallet_hold(public.wallet_holds) to service_role;

-- ── 5. Guard staff-UI RPCs so outsiders/anon cannot invoke them directly ──
create or replace function public.fee_other_approvers()
returns integer
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role'
     and not (auth.uid() is not null and is_staff()) then
    raise exception 'FORBIDDEN';
  end if;
  return (
    select count(distinct u.id)::int
      from auth.users u
     where u.id is distinct from auth.uid()
       and u.deleted_at is null and (u.banned_until is null or u.banned_until < now())
       and (exists (select 1 from public.user_roles r where r.user_id = u.id and r.role_code = 'admin')
            or exists (select 1 from public.user_roles r join public.role_permissions rp on rp.role_code = r.role_code
                        where r.user_id = u.id and rp.area = 'finance' and rp.action = 'approve'))
  );
end $function$;

revoke all on function public.fee_other_approvers() from public, anon;
grant execute on function public.fee_other_approvers() to authenticated, service_role;

create or replace function public.backup_overdue()
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role'
     and not (auth.uid() is not null and can('backups', 'view')) then
    raise exception 'FORBIDDEN';
  end if;
  return not exists(
    select 1 from backups
     where status = 'completed'
       and finished_at > now() - make_interval(hours => coalesce((setting('backup_settings')->>'alert_missing_hours')::int, 26))
  );
end $function$;

revoke all on function public.backup_overdue() from public, anon;
grant execute on function public.backup_overdue() to authenticated, service_role;

create or replace function public.product_publish_blocker(p_product uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role'
     and not (auth.uid() is not null and is_staff()) then
    raise exception 'FORBIDDEN';
  end if;
  return (
    select case
      when exists (select 1 from suppliers s join supplier_products sp on sp.supplier_id = s.id where sp.product_id = p.id and s.identity_status <> 'ok')
        then 'the supplier has unresolved legal-name variants — pick the canonical name in Admin → Suppliers'
      when exists (select 1 from import_review_items where product_id = p.id and status in ('open', 'held'))
        then 'it has open import review items — resolve them in Admin → Bulk import → Review'
      when p.listing_status in ('needs_quote', 'in_development') then 'the supplier has not quoted a price yet'
      when not exists (select 1 from price_tiers where product_id = p.id) then 'it has no buyer price'
    end
    from products p where p.id = p_product and p.external_id is not null
  );
end $function$;

revoke all on function public.product_publish_blocker(uuid) from public, anon;
grant execute on function public.product_publish_blocker(uuid) to authenticated, service_role;

create or replace function public.tk_deposit_pct()
returns integer
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role'
     and not (auth.uid() is not null and is_staff()) then
    raise exception 'FORBIDDEN';
  end if;
  return (
    select case when jsonb_typeof(setting('turnkey.deposit_pct')) = 'number'
                 and (setting('turnkey.deposit_pct') #>> '{}')::numeric between 1 and 100
                 and (setting('turnkey.deposit_pct') #>> '{}')::numeric = trunc((setting('turnkey.deposit_pct') #>> '{}')::numeric)
                then (setting('turnkey.deposit_pct') #>> '{}')::integer end
  );
end $function$;

revoke all on function public.tk_deposit_pct() from public, anon;
grant execute on function public.tk_deposit_pct() to authenticated, service_role;

create or replace function public.tk_am_waiver_threshold_cents()
returns bigint
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role'
     and not (auth.uid() is not null and is_staff()) then
    raise exception 'FORBIDDEN';
  end if;
  return (
    select case when jsonb_typeof(setting('turnkey.am_waiver_threshold_cents')) = 'number'
                 and (setting('turnkey.am_waiver_threshold_cents') #>> '{}')::numeric > 0
                 and (setting('turnkey.am_waiver_threshold_cents') #>> '{}')::numeric = trunc((setting('turnkey.am_waiver_threshold_cents') #>> '{}')::numeric)
                then (setting('turnkey.am_waiver_threshold_cents') #>> '{}')::bigint end
  );
end $function$;

revoke all on function public.tk_am_waiver_threshold_cents() from public, anon;
grant execute on function public.tk_am_waiver_threshold_cents() to authenticated, service_role;

create or replace function public.tk_passport_retention_days()
returns integer
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role'
     and not (auth.uid() is not null and is_staff()) then
    raise exception 'FORBIDDEN';
  end if;
  return (
    select coalesce(case when jsonb_typeof(setting('turnkey.passport_retention_days')) = 'number'
                          and (setting('turnkey.passport_retention_days') #>> '{}')::numeric between 1 and 365
                          and (setting('turnkey.passport_retention_days') #>> '{}')::numeric = trunc((setting('turnkey.passport_retention_days') #>> '{}')::numeric)
                         then (setting('turnkey.passport_retention_days') #>> '{}')::integer end, 30)
  );
end $function$;

revoke all on function public.tk_passport_retention_days() from public, anon;
grant execute on function public.tk_passport_retention_days() to authenticated, service_role;

-- ── 6. SEC-012 · Remove unnecessary anon grants on legacy functions & 0-policy tables ──
revoke all on function public.payment_supports_currency(text) from public, anon;
grant execute on function public.payment_supports_currency(text) to authenticated, service_role;

-- (Phase 0A integration review: current_platform_currency() and convert_amount() stay executable by anon — they expose
--  only the platform currency and a public FX conversion; closing them gave no security benefit and risked public pages.)



revoke all on function public.current_service_price(text, text) from public, anon;
grant execute on function public.current_service_price(text, text) to authenticated, service_role;

revoke all on function public.round_minor(numeric, text) from public, anon;
grant execute on function public.round_minor(numeric, text) to authenticated, service_role;

revoke all on table public._migrations from public, anon, authenticated;
revoke all on table public.dropship_compliance_requests from public, anon, authenticated;
revoke all on table public.freed_supplier_codes from public, anon, authenticated;
revoke all on table public.idempotency_keys from public, anon, authenticated;
