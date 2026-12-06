-- 317 · Phase 0A remediation (W7, NEW-001): stop human-readable code generators from truncating when sequence counters
-- exceed the pad width (lpad(n::text, width, '0') drops leading/trailing digits above 10^width - 1 and causes collisions).
--
-- Reversible: supabase/migrations/down/20261101000317_new001_code_padding.down.sql
-- Rule 5: zero RLS policies modified. Existing data rows are NOT rewritten.

-- ───────────────────────── 1. Helper: pad only when shorter than width ─────────────────────────

create or replace function public.pad_code(n bigint, width integer)
 returns text
 language sql
 immutable
 set search_path to 'public'
as $function$
  select case
    when length(n::text) >= width then n::text
    else lpad(n::text, width, '0')
  end
$function$;

-- All 24 tables using column defaults below have RLS enabled with zero INSERT/ALL policies for anon/authenticated;
-- direct inserts run as postgres (via SECURITY DEFINER RPCs) or service_role, and no SECURITY INVOKER code calls pad_code.
-- Pure formatting helper used by column defaults (which run as the inserting role): executable by signed-in users and the
-- service role so a default can never fail on a permission check; nothing to protect, it only formats a number.
revoke all on function public.pad_code(bigint, integer) from public, anon;
grant execute on function public.pad_code(bigint, integer) to authenticated, service_role;

-- ───────────────────────── 2. Column defaults (all 24 lpad(nextval) tables) ─────────────────────────

alter table public.data_exports       alter column code       set default ('EX-'::text    || public.pad_code(nextval('public.seq_export'::regclass), 4));
alter table public.dropship_cases     alter column code       set default ('DSC-'::text   || public.pad_code(nextval('public.seq_dropship_case'::regclass), 5));
alter table public.dropship_partners  alter column code       set default ('PTR-'::text   || public.pad_code(nextval('public.dropship_partner_seq'::regclass), 4));
alter table public.journals           alter column number     set default ('JRN-'::text   || public.pad_code(nextval('public.seq_journal'::regclass), 6));
alter table public.organizations      alter column buyer_code set default ('BUYER-'::text || public.pad_code(nextval('public.seq_buyer_code'::regclass), 4));
alter table public.pools              alter column code       set default ('POOL-'::text  || public.pad_code(nextval('public.seq_pool'::regclass), 4));
alter table public.restore_requests   alter column code       set default ('RS-'::text    || public.pad_code(nextval('public.seq_restore'::regclass), 4));
alter table public.service_requests   alter column code       set default ('SRV-'::text   || public.pad_code(nextval('public.seq_service_request'::regclass), 4));
alter table public.staff_approvals    alter column code       set default ('APR-'::text   || public.pad_code(nextval('public.seq_staff_approval'::regclass), 5));
alter table public.tk_client_projects alter column code       set default ('TKP-'::text   || public.pad_code(nextval('public.seq_tk_client_project'::regclass), 5));
alter table public.turnkey_leads      alter column reference  set default ((('TK-'::text  || to_char(now(), 'YYYY'::text)) || '-'::text) || public.pad_code(nextval('public.seq_turnkey_lead'::regclass), 5));
alter table public.wh_applications    alter column code       set default ('APP-'::text   || public.pad_code(nextval('public.seq_wh_application'::regclass), 4));
alter table public.wh_asns            alter column code       set default ('ASN-'::text   || public.pad_code(nextval('public.seq_wh_asn'::regclass), 4));
alter table public.wh_dispatches      alter column code       set default ('DP-'::text    || public.pad_code(nextval('public.seq_wh_dispatch'::regclass), 6));
alter table public.wh_exceptions      alter column code       set default ('EX-'::text    || public.pad_code(nextval('public.seq_wh_exception'::regclass), 6));
alter table public.wh_freight_pallets alter column code       set default ('FP-'::text    || public.pad_code(nextval('public.seq_wh_freight'::regclass), 6));
alter table public.wh_lots            alter column lot_code   set default ('LOT-'::text   || public.pad_code(nextval('public.seq_wh_lot'::regclass), 5));
alter table public.wh_orders          alter column code       set default ('WO-'::text    || public.pad_code(nextval('public.seq_wh_order'::regclass), 6));
alter table public.wh_pallets         alter column code       set default ('PAL-'::text   || public.pad_code(nextval('public.seq_wh_pallet'::regclass), 5));
alter table public.wh_returns         alter column code       set default ('RT-'::text    || public.pad_code(nextval('public.seq_wh_return'::regclass), 4));
alter table public.wh_shipments       alter column code       set default ('WS-'::text    || public.pad_code(nextval('public.seq_wh_shipment'::regclass), 6));
alter table public.wh_stock_counts    alter column code       set default ('SC-'::text    || public.pad_code(nextval('public.seq_wh_stock_count'::regclass), 5));
alter table public.wh_stock_disposals alter column code       set default ('DSP-'::text   || public.pad_code(nextval('public.seq_wh_disposal'::regclass), 5));
alter table public.wh_transfers       alter column code       set default ('TRF-'::text   || public.pad_code(nextval('public.seq_wh_transfer'::regclass), 4));

-- ───────────────────────── 3. Function bodies (live staging definitions, only lpad changed) ─────────────────────────

-- 3a. next_store_order_number() — seq_store_order starts at 100001 with width 6 (<10x headroom from first order)
create or replace function public.next_store_order_number()
 returns text
 language sql
 security definer
 set search_path to 'public'
as $function$
  select 'DSO-' || public.pad_code(nextval('public.seq_store_order'), 6)
$function$;

revoke all on function public.next_store_order_number() from public, anon, authenticated;
grant execute on function public.next_store_order_number() to service_role;

-- 3b. next_dropship_import_job_code() — width 4 (CHECK already ^IMP-[0-9]{4,}$)
create or replace function public.next_dropship_import_job_code()
 returns text
 language sql
 security definer
 set search_path to 'public'
as $function$
  select 'IMP-' || public.pad_code(nextval('public.seq_dropship_import_job'), 4)
$function$;

revoke all on function public.next_dropship_import_job_code() from public, anon, authenticated;
grant execute on function public.next_dropship_import_job_code() to service_role;

-- 3c. create_brand_project(jsonb) — brand_project_seq width 4 (MB-XXXX)
create or replace function public.create_brand_project(p jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_org uuid := my_org_id();
  v_product uuid := nullif(p->>'product_id', '')::uuid;
  v_ref text; v_id uuid; v_logos text[]; v_title text; v_notified int := 0; v_has_mgr boolean;
  v_brand text := nullif(left(btrim(coalesce(p->>'brand_name', '')), 120), '');
  v_route text := nullif(btrim(coalesce(p->>'artwork_route', '')), '');
  v_needed date;
  v_carriers text[];
begin
  if auth.uid() is null or v_org is null then raise exception 'NOT_A_CUSTOMER'; end if;
  if v_product is not null then
    select p2.title into v_title from products p2 join suppliers s on s.id = p2.supplier_id
     where p2.id = v_product and p2.status = 'live' and s.verified and s.archived_at is null;
    if v_title is null then raise exception 'PRODUCT_NOT_VERIFIED'; end if;
  elsif coalesce(btrim(p->>'product_link'), '') = '' then
    raise exception 'PRODUCT_REQUIRED';
  end if;
  select coalesce(array_agg(x), '{}') into v_logos from jsonb_array_elements_text(coalesce(p->'logo_paths', '[]')) x;
  if exists (select 1 from unnest(v_logos) l where split_part(l, '/', 1) <> v_org::text) then raise exception 'BAD_LOGO_PATH'; end if;
  -- 273 (QA BUG-3/BUG-5): brand name + artwork route are required; needed-by may not be in the past
  if v_brand is null then raise exception 'BRAND_NAME_REQUIRED'; end if;
  if v_route is null or v_route not in ('send_ready', 'design_for_me', 'logo_only') then raise exception 'ARTWORK_ROUTE_REQUIRED'; end if;
  if coalesce(btrim(p->>'needed_by'), '') <> '' then
    begin v_needed := (p->>'needed_by')::date; exception when others then raise exception 'NEEDED_BY_INVALID'; end;
    -- "today" in the buyer's own time zone is never earlier than today on the far side of the date line
    if v_needed < (now() at time zone 'Etc/GMT+12')::date then raise exception 'NEEDED_BY_PAST'; end if;
  end if;
  select coalesce(array_agg(left(btrim(x), 40)) filter (where btrim(x) <> ''), '{}') into v_carriers
    from (select x from jsonb_array_elements_text(coalesce(p->'brand_carriers', '[]')) x limit 10) s;
  if (p->>'stock_destination') = 'bulk' and coalesce(p->>'bulk_country', '') !~ '^[A-Z]{2}$' then raise exception 'BULK_COUNTRY_REQUIRED'; end if;

  v_ref := 'MB-' || public.pad_code(nextval('brand_project_seq'), 4);
  insert into brand_projects(ref, org_id, created_by, product_id, product_link, quantity, markets, method, packaging, colours, logo_paths, stock_destination, bulk_country, stores, note, status_changed_at,
                             brand_name, needed_by, artwork_route, brand_carriers)
  values (v_ref, v_org, auth.uid(), v_product, nullif(left(btrim(p->>'product_link'), 500), ''), nullif(p->>'quantity', '')::int,
          coalesce((select array_agg(left(x, 2)) from jsonb_array_elements_text(coalesce(p->'markets', '[]')) x), '{}'),
          nullif(p->>'method', ''), nullif(p->>'packaging', ''), nullif(left(btrim(p->>'colours'), 300), ''), v_logos,
          nullif(p->>'stock_destination', ''), nullif(p->>'bulk_country', ''),
          coalesce((select array_agg(left(x, 30)) from jsonb_array_elements_text(coalesce(p->'stores', '[]')) x), '{}'),
          nullif(left(btrim(p->>'note'), 2000), ''), now(),
          v_brand, v_needed, v_route, v_carriers)
  returning id into v_id;

  perform audit('brand_project.created', v_org, 'brand', 'brand_project', v_ref, null,
                jsonb_build_object('product_id', v_product, 'method', p->>'method', 'quantity', p->>'quantity', 'logos', coalesce(array_length(v_logos, 1), 0)));

  -- staff alert (staff only: no org_id, so it never shows in the customer's list): primary account manager, else every admin
  v_has_mgr := exists (select 1 from account_managers am where am.org_id = v_org and am.is_primary);
  insert into notifications(user_id, org_id, title, body, link, service, dedupe_key)
  select u, null, 'New brand project ' || v_ref || case when v_has_mgr then '' else ' — needs an account manager' end,
         coalesce(v_title, 'Product link') || coalesce(' · ' || (p->>'quantity') || ' units', ''),
         '/admin/brand-projects/' || v_id, 'brand', 'brand_project:' || v_id || ':submitted:' || u
  from (select am.staff_user_id u from account_managers am where am.org_id = v_org and am.is_primary
        union select ur.user_id from user_roles ur where ur.role_code = 'admin' and not v_has_mgr) t
  on conflict (dedupe_key) do nothing;
  get diagnostics v_notified = row_count;

  -- the customer's confirmation (like "Sourcing request received")
  insert into notifications(org_id, title, body, link, service, dedupe_key)
  values (v_org, 'Brand project received · ' || v_ref, 'Your account manager sends a proof and a quote before you pay.',
          '/account/brand?project=' || v_ref, 'brand', 'brand_project:' || v_id || ':received')
  on conflict (dedupe_key) do nothing;

  return jsonb_build_object('id', v_id, 'ref', v_ref, 'notified', v_notified, 'needs_manager', not v_has_mgr);
end $function$;

revoke all on function public.create_brand_project(jsonb) from public, anon;
grant execute on function public.create_brand_project(jsonb) to authenticated, service_role;

-- 3d. confirm_bank_transfer(uuid, bigint, text, text, text, text) — RCT-W-YYYY-XXXXX (seq_invoice, width 5)
create or replace function public.confirm_bank_transfer(p_topup uuid, p_amount_received_cents bigint, p_bank_ref text, p_note text default null::text, p_reason text default null::text, p_reason_text text default null::text)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  t public.wallet_topups;
  v_doc uuid;
  v_no text;
  v_reason text;
  v_text text;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_entity uuid := current_legal_entity_id(now());
  v_ent public.legal_entities;
begin
  perform require_step_up();
  if not can('wallet', 'approve') then raise exception 'FORBIDDEN'; end if;
  if p_amount_received_cents is null or p_amount_received_cents <= 0 then raise exception 'INVALID_AMOUNT'; end if;
  if coalesce(trim(p_bank_ref), '') = '' then raise exception 'BANK_REF_REQUIRED'; end if;
  select * into t from public.wallet_topups where id = p_topup for update;
  if t.id is null then raise exception 'NOT_FOUND'; end if;
  if t.status = 'credited' then return t.receipt_id; end if;
  if t.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  if p_amount_received_cents <> t.amount_cents then
    v_reason := nullif(trim(coalesce(p_reason, '')), '');
    if v_reason is null then raise exception 'DIFFERENCE_REASON_REQUIRED'; end if;
    if v_reason not in ('bank_charges', 'exchange_rate', 'partial_payment', 'other') then raise exception 'INVALID_REASON'; end if;
    if v_reason = 'other' then
      v_text := nullif(trim(coalesce(p_reason_text, '')), '');
      if v_text is null then raise exception 'REASON_TEXT_REQUIRED'; end if;
      if char_length(v_text) > 80 then raise exception 'REASON_TEXT_TOO_LONG'; end if;
    end if;
  end if;
  if auth.uid() is not null and auth.role() <> 'service_role' then
    perform public._require_staff_approval('payment', 'wallet_topup', p_topup::text, p_amount_received_cents, t.currency);
  end if;
  perform post_journal('Bank transfer ' || coalesce(t.reference, '') || ' · ' || trim(p_bank_ref), jsonb_build_array(
    jsonb_build_object('account', cash_account(t.currency), 'debit', p_amount_received_cents, 'credit', 0),
    jsonb_build_object('account', wallet_account(t.org_id, t.currency), 'debit', 0, 'credit', p_amount_received_cents, 'org', t.org_id)
  ), 'topup:' || p_topup, 'topup', 'wallet_topup', p_topup);

  select * into v_ent from public.legal_entities where id = v_entity;
  v_no := 'RCT-W-' || to_char(now(), 'YYYY') || '-' || public.pad_code(nextval('seq_invoice'), 5);
  insert into public.documents(org_id, legal_entity_id, doc_type, number, amount_cents, currency, status, data)
  values (
    t.org_id, v_entity, 'receipt', v_no, p_amount_received_cents, t.currency, 'paid',
    jsonb_build_object(
      'kind', 'wallet_topup', 'service', 'wallet', 'ref', t.reference, 'topup_id', p_topup, 'bank_ref', trim(p_bank_ref),
      'claimed_cents', t.amount_cents, 'difference_reason', transfer_reason_label(v_reason, v_text),
      'issuer', coalesce(v_ent.legal_name, (select legal_name from public.company_profile where id = 1)),
      'legal_entity_code', v_ent.code
    )
  )
  returning id into v_doc;

  update public.wallet_topups set status = 'credited', amount_received_cents = p_amount_received_cents, bank_ref = trim(p_bank_ref),
         received_reason = v_reason, received_reason_text = v_text, received_note = v_note,
         confirmed_by = auth.uid(), confirmed_at = now(), receipt_id = v_doc where id = p_topup;
  perform log_status('wallet_topup', p_topup, 'pending', 'credited');
  perform audit('wallet.transfer_confirmed', t.org_id, 'wallet', 'wallet_topup', p_topup::text, jsonb_build_object('status', 'pending', 'claimed_cents', t.amount_cents),
                jsonb_build_object('status', 'credited', 'received_cents', p_amount_received_cents, 'bank_ref', trim(p_bank_ref),
                                   'customer_reason', transfer_reason_label(v_reason, v_text), 'internal_note', v_note, 'receipt', v_no));
  perform emit_event('wallet.updated', 'wallet_topup', p_topup, jsonb_build_object('org_id', t.org_id, 'currency', t.currency));
  return v_doc;
end $function$;

revoke all on function public.confirm_bank_transfer(uuid, bigint, text, text, text, text) from public, anon;
grant execute on function public.confirm_bank_transfer(uuid, bigint, text, text, text, text) to authenticated, service_role;

-- 3e. dropship_variant_model_no_and_item_guard() — width 2 (99 variants/product; CHECK already ^DS-[0-9]{6,}-[0-9]{2,}$)
create or replace function public.dropship_variant_model_no_and_item_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_prod public.dropship_products;
  v_seq integer;
  v_l numeric(8,2);
  v_w numeric(8,2);
  v_h numeric(8,2);
begin
  if tg_op = 'INSERT' then
    update public.dropship_products
       set last_variant_seq = last_variant_seq + 1
     where id = new.product_id
     returning * into v_prod;

    if v_prod.id is null then
      raise exception 'NOT_FOUND: parent dropship_products row % not found', new.product_id;
    end if;

    v_seq := v_prod.last_variant_seq;
    new.model_no := v_prod.model_no || '-' || public.pad_code(v_seq, 2);

    if new.item_id is null then
      v_l := case when v_prod.dimensions_cm ? 'l' and (v_prod.dimensions_cm->>'l') ~ '^[0-9]+(\.[0-9]+)?$' and (v_prod.dimensions_cm->>'l')::numeric > 0 then round((v_prod.dimensions_cm->>'l')::numeric, 2) else null end;
      v_w := case when v_prod.dimensions_cm ? 'w' and (v_prod.dimensions_cm->>'w') ~ '^[0-9]+(\.[0-9]+)?$' and (v_prod.dimensions_cm->>'w')::numeric > 0 then round((v_prod.dimensions_cm->>'w')::numeric, 2) else null end;
      v_h := case when v_prod.dimensions_cm ? 'h' and (v_prod.dimensions_cm->>'h') ~ '^[0-9]+(\.[0-9]+)?$' and (v_prod.dimensions_cm->>'h')::numeric > 0 then round((v_prod.dimensions_cm->>'h')::numeric, 2) else null end;

      insert into public.item_master (
        sourcing_product_id,
        origin_country,
        weight_g,
        box_l_cm,
        box_w_cm,
        box_h_cm,
        has_battery,
        has_liquid,
        hs_verified
      ) values (
        null,
        v_prod.origin_country,
        v_prod.weight_g,
        v_l,
        v_w,
        v_h,
        coalesce(v_prod.has_battery, false),
        coalesce(v_prod.has_liquid, false),
        false
      )
      returning id into new.item_id;
    end if;
  else
    if new.model_no is distinct from old.model_no then
      raise exception 'MODEL_NO_IMMUTABLE: dropship_variants.model_no cannot be changed';
    end if;
  end if;
  return new;
end $function$;

revoke all on function public.dropship_variant_model_no_and_item_guard() from public, anon, authenticated;
grant execute on function public.dropship_variant_model_no_and_item_guard() to service_role;
