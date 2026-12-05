-- down 311 · reverses SEC-001, DS-007, SEC-006, SEC-012, and W1 probe hardening (WARNING: emergency rollback only).

-- ── 6. Restore 0-policy table grants & legacy anon function grants ──
grant select, insert, update, delete, truncate, references, trigger on table public._migrations to anon, authenticated;
grant select, insert, update, delete, truncate, references, trigger on table public.dropship_compliance_requests to anon, authenticated;
grant select, insert, update, delete, truncate, references, trigger on table public.freed_supplier_codes to anon, authenticated;
grant select, insert, update, delete, truncate, references, trigger on table public.idempotency_keys to anon, authenticated;

grant execute on function public.payment_supports_currency(text) to public, anon, authenticated, service_role;
grant execute on function public.current_service_price(text, text) to public, anon, authenticated, service_role;
grant execute on function public.round_minor(numeric, text) to public, anon, authenticated, service_role;

-- ── 5. Restore original staff-UI RPC bodies & ACLs ──
create or replace function public.fee_other_approvers()
returns integer
language sql
stable
security definer
set search_path to 'public'
as $function$
  select count(distinct u.id)::int
    from auth.users u
   where u.id is distinct from auth.uid()
     and u.deleted_at is null and (u.banned_until is null or u.banned_until < now())
     and (exists (select 1 from public.user_roles r where r.user_id = u.id and r.role_code = 'admin')
          or exists (select 1 from public.user_roles r join public.role_permissions rp on rp.role_code = r.role_code
                      where r.user_id = u.id and rp.area = 'finance' and rp.action = 'approve'))
$function$;
revoke all on function public.fee_other_approvers() from public, anon;
grant execute on function public.fee_other_approvers() to authenticated, service_role;

create or replace function public.backup_overdue()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select not exists(select 1 from backups where status = 'completed'
                    and finished_at > now() - make_interval(hours => coalesce((setting('backup_settings')->>'alert_missing_hours')::int, 26)));
$function$;
revoke all on function public.backup_overdue() from public, anon;
grant execute on function public.backup_overdue() to authenticated, service_role;

create or replace function public.product_publish_blocker(p_product uuid)
returns text
language sql
stable
security definer
set search_path to 'public'
as $function$
  select case
    when exists (select 1 from suppliers s join supplier_products sp on sp.supplier_id = s.id where sp.product_id = p.id and s.identity_status <> 'ok')
      then 'the supplier has unresolved legal-name variants — pick the canonical name in Admin → Suppliers'
    when exists (select 1 from import_review_items where product_id = p.id and status in ('open', 'held'))
      then 'it has open import review items — resolve them in Admin → Bulk import → Review'
    when p.listing_status in ('needs_quote', 'in_development') then 'the supplier has not quoted a price yet'
    when not exists (select 1 from price_tiers where product_id = p.id) then 'it has no buyer price'
  end
  from products p where p.id = p_product and p.external_id is not null
$function$;
grant execute on function public.product_publish_blocker(uuid) to public, anon, authenticated, service_role;

create or replace function public.tk_deposit_pct()
returns integer
language sql
stable
security definer
set search_path to 'public'
as $function$
  select case when jsonb_typeof(setting('turnkey.deposit_pct')) = 'number'
               and (setting('turnkey.deposit_pct') #>> '{}')::numeric between 1 and 100
               and (setting('turnkey.deposit_pct') #>> '{}')::numeric = trunc((setting('turnkey.deposit_pct') #>> '{}')::numeric)
              then (setting('turnkey.deposit_pct') #>> '{}')::integer end;
$function$;
revoke all on function public.tk_deposit_pct() from public, anon;
grant execute on function public.tk_deposit_pct() to authenticated, service_role;

create or replace function public.tk_am_waiver_threshold_cents()
returns bigint
language sql
stable
security definer
set search_path to 'public'
as $function$
  select case when jsonb_typeof(setting('turnkey.am_waiver_threshold_cents')) = 'number'
               and (setting('turnkey.am_waiver_threshold_cents') #>> '{}')::numeric > 0
               and (setting('turnkey.am_waiver_threshold_cents') #>> '{}')::numeric = trunc((setting('turnkey.am_waiver_threshold_cents') #>> '{}')::numeric)
              then (setting('turnkey.am_waiver_threshold_cents') #>> '{}')::bigint end;
$function$;
revoke all on function public.tk_am_waiver_threshold_cents() from public, anon;
grant execute on function public.tk_am_waiver_threshold_cents() to authenticated, service_role;

create or replace function public.tk_passport_retention_days()
returns integer
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce(case when jsonb_typeof(setting('turnkey.passport_retention_days')) = 'number'
                        and (setting('turnkey.passport_retention_days') #>> '{}')::numeric between 1 and 365
                        and (setting('turnkey.passport_retention_days') #>> '{}')::numeric = trunc((setting('turnkey.passport_retention_days') #>> '{}')::numeric)
                       then (setting('turnkey.passport_retention_days') #>> '{}')::integer end, 30);
$function$;
revoke all on function public.tk_passport_retention_days() from public, anon;
grant execute on function public.tk_passport_retention_days() to authenticated, service_role;

-- ── 4. Restore grants on internal helpers ──
grant execute on function public.process_dropship_domain_events(integer) to authenticated, service_role;
grant execute on function public.protection_hold_account(uuid, text) to authenticated, service_role;
grant execute on function public.vat_output_account(text) to authenticated, service_role;
grant execute on function public.user_is_staff(uuid) to authenticated, service_role;
grant execute on function public.product_submit_blocker(uuid) to public, anon, authenticated, service_role;
grant execute on function public.brand_project_paid(uuid) to authenticated, service_role;
grant execute on function public.tk_fee_is_paid(uuid) to authenticated, service_role;
grant execute on function public.ds_product_delete_blockers(uuid) to authenticated, service_role;
grant execute on function public.calc_billed_weight_g(uuid, numeric, integer) to authenticated, service_role;
grant execute on function public.resolve_dropship_status_mapping(text, text) to authenticated, service_role;
grant execute on function public.stock_owner_octopus() to authenticated, service_role;
grant execute on function public.payment_division_for_service(text, uuid) to authenticated, service_role;
grant execute on function public.next_dropship_import_job_code() to authenticated, service_role;
grant execute on function public.next_ds_product_model_no() to authenticated, service_role;
grant execute on function public.next_store_order_number() to authenticated, service_role;
grant execute on function public.dropship_feature_on(text) to authenticated, service_role;
grant execute on function public.dropship_product_supplier_eligible(public.dropship_products) to authenticated, service_role;
grant execute on function public.pool_setting_int(text, integer) to public, anon, authenticated, service_role;
grant execute on function public.pool_unit_price(uuid, integer, text, uuid) to public, anon, authenticated, service_role;
grant execute on function public.current_legal_entity_id(timestamp with time zone) to anon, authenticated, service_role;
grant execute on function public.division_of_audit(public.audit_log) to public, anon, authenticated, service_role;
grant execute on function public.division_of_document(public.documents) to public, anon, authenticated, service_role;
grant execute on function public.division_of_journal(public.journals) to public, anon, authenticated, service_role;
grant execute on function public.division_of_notification(public.notifications) to public, anon, authenticated, service_role;
grant execute on function public.division_of_order(public.orders) to public, anon, authenticated, service_role;
grant execute on function public.division_of_payment(public.payments) to public, anon, authenticated, service_role;
grant execute on function public.division_of_proforma(public.proforma_invoices) to public, anon, authenticated, service_role;
grant execute on function public.division_of_quote(public.quotes) to public, anon, authenticated, service_role;
grant execute on function public.division_of_rfq(public.rfqs) to public, anon, authenticated, service_role;
grant execute on function public.division_of_service_request(public.service_requests) to public, anon, authenticated, service_role;
grant execute on function public.division_of_shipment(public.shipments) to public, anon, authenticated, service_role;
grant execute on function public.division_of_wallet_hold(public.wallet_holds) to public, anon, authenticated, service_role;

-- ── 3. Restore site_settings.is_public ──
update public.site_settings
   set is_public = true
 where key in ('pricing.default_markup_pct', 'demo_wipe', 'shipping.carrier_public_label');

-- ── 2. Restore original get_dropship_variant_stock ──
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
  v_is_staff boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (auth.uid() is not null and is_staff() and not distributor_restricted());
begin
  select * into v_var from public.dropship_variants where id = p_variant_id;
  if v_var.id is null then
    return null;
  end if;
  select * into v_prod from public.dropship_products where id = v_var.product_id;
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
    -- merchants: the sellable number and its label — never the mode, supplier, warehouse, bin, lot or location
    return jsonb_build_object('stock_tracked', true, 'stock_status', v_status, 'sellable_qty', v_sell);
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
    return jsonb_build_object('stock_tracked', v_sp.stock_qty is not null, 'stock_status', v_status, 'sellable_qty', v_sell);
  end if;
end $function$;
revoke all on function public.get_dropship_variant_stock(uuid, text) from public, anon;
grant execute on function public.get_dropship_variant_stock(uuid, text) to authenticated, service_role;

-- ── 1. Restore SEC-001 grants ──
grant execute on function public.setting(text) to public, anon, authenticated, service_role;
grant execute on function public.setting_bool(text) to public, anon, authenticated, service_role;
grant execute on function public.compute_uae_vat(uuid, uuid, bigint) to anon, authenticated, service_role;
grant execute on function public.is_uae_vat_entity(uuid) to anon, authenticated, service_role;
grant execute on function public.uae_vat_json(uuid, bigint, integer, bigint, text) to anon, authenticated, service_role;
