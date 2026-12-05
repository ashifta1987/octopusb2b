-- 315 · Phase 0A remediation (W5): authz / staff deactivation / profiles guard, bulk import distributor isolation,
-- two-person staff_approvals enforcement in money RPCs, Warehouse OS direct stock block, and two-person supplier verification.
--
-- Reversible: supabase/migrations/down/20261101000315_sec_w5_authz_approvals_inventory.down.sql
-- Rule 5: zero existing RLS policies modified.

-- ───────────────────────── 1. SEC-004 / SOP-003: active profile enforcement & profiles BEFORE UPDATE guard ─────────────────────────

create or replace function public.is_staff()
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists(select 1 from user_roles ur join roles r on r.code = ur.role_code where ur.user_id = auth.uid() and r.is_staff)
     and staff_aal_ok()
     and not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true);
$function$;

create or replace function public.is_admin()
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists(select 1 from user_roles where user_id = auth.uid() and role_code = 'admin')
     and staff_aal_ok()
     and not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true);
$function$;

create or replace function public.has_permission(p_user uuid, p_area text, p_action text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select (exists(select 1 from user_roles where user_id = p_user and role_code = 'admin')
       or exists(select 1 from user_roles ur join role_permissions rp on rp.role_code = ur.role_code
                 where ur.user_id = p_user and rp.area = p_area and rp.action = p_action))
     and (p_user is distinct from auth.uid() or staff_aal_ok())
     and not exists (select 1 from public.profiles pr where pr.id = p_user and pr.active is not true);
$function$;

create or replace function public.has_role(p_role text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists(select 1 from user_roles where user_id = auth.uid() and role_code = p_role)
     and (not exists(select 1 from roles where code = p_role and is_staff) or staff_aal_ok())
     and not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true);
$function$;

create or replace function public.user_is_staff(p_user uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists(select 1 from user_roles ur join roles r on r.code = ur.role_code where ur.user_id = p_user and r.is_staff)
     and not exists (select 1 from public.profiles pr where pr.id = p_user and pr.active is not true);
$function$;

create or replace function public.in_division(p_division uuid, p_roles text[] default null::text[])
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select case
    when auth.uid() is null then false
    when exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true) then false
    -- company-wide roles: every division and the company-wide (empty-division) rows
    when exists (select 1 from user_roles where user_id = auth.uid() and role_code in ('admin', 'finance', 'support')) then staff_aal_ok()
    when p_division is null then false
    else staff_aal_ok() and exists (select 1 from division_members m where m.user_id = auth.uid() and m.division_id = p_division
                                    and (p_roles is null or m.role = any (p_roles)))
  end
$function$;

create or replace function public.wh_role(p_warehouse text)
 returns text
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select case
    when auth.uid() is null then null
    when not staff_aal_ok() then null
    when exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true) then null
    when is_admin() then 'admin'
    else (select s.role from public.warehouse_staff s
           where s.user_id = auth.uid() and s.warehouse_code = p_warehouse and s.suspended_at is null)
  end
$function$;

create or replace function public.wh_user_can(p_user uuid, p_action text, p_warehouse text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select p_user is not null
     and (p_user is distinct from auth.uid() or staff_aal_ok())
     and not exists (select 1 from public.profiles pr where pr.id = p_user and pr.active is not true)
     and (
       exists (select 1 from public.user_roles r where r.user_id = p_user and r.role_code = 'admin')
       or exists (select 1 from public.warehouse_staff s join public.wh_role_capabilities c on c.role = s.role and c.action = p_action
                   where s.user_id = p_user and s.warehouse_code = p_warehouse and s.suspended_at is null))
$function$;

create or replace function public.warehouse_can_edit()
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select auth.uid() is not null and staff_aal_ok()
     and not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true)
     and (
       is_admin()
       or exists (
         select 1
           from public.division_members m
          where m.user_id = auth.uid()
            and m.division_id = division_id_of('3PL')
            and m.role in ('manager', 'staff')
       )
     )
$function$;

create or replace function public.is_company_wide_finance_or_admin()
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select auth.uid() is not null and staff_aal_ok()
     and not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true)
     and exists (
       select 1 from user_roles where user_id = auth.uid() and role_code in ('admin', 'finance')
     )
$function$;

create or replace function public.dropship_can_see_costs(p_division uuid default division_id_of('DS'::text))
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select auth.uid() is not null and staff_aal_ok()
     and not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true)
     and (
       exists (select 1 from user_roles where user_id = auth.uid() and role_code in ('admin', 'finance'))
       or exists (select 1 from division_members m where m.user_id = auth.uid() and m.division_id = p_division)
     )
$function$;

create or replace function public.dropship_can_edit(p_division uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select auth.uid() is not null and staff_aal_ok()
     and not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true)
     and (
       exists (select 1 from user_roles where user_id = auth.uid() and role_code = 'admin')
       or exists (select 1 from division_members m where m.user_id = auth.uid() and m.division_id = p_division and m.role in ('manager', 'staff'))
     )
$function$;

create or replace function public.is_my_supplier(p_supplier uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true)
     and ((exists(select 1 from distributor_suppliers where distributor_id = auth.uid() and supplier_id = p_supplier) and staff_aal_ok())
          or exists(select 1 from suppliers where id = p_supplier and user_id = auth.uid()));
$function$;

create or replace function public.is_my_customer(p_org uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists(select 1 from account_managers am where am.org_id = p_org and am.staff_user_id = auth.uid() and am.is_primary)
     and staff_aal_ok()
     and not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.active is not true);
$function$;

create or replace function public.tk_is_inspector(p_user uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select p_user is not null
     and not exists (select 1 from public.profiles pr where pr.id = p_user and pr.active is not true)
     and exists (
       select 1 from public.user_roles ur join public.roles r on r.code = ur.role_code
        where ur.user_id = p_user and r.is_staff
          and (ur.role_code = 'admin' or exists (select 1 from public.role_permissions rp where rp.role_code = ur.role_code and rp.area = 'turnkey_qc' and rp.action = 'edit'))
     );
$function$;

create or replace function public.set_out_of_office(p_value boolean)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if not is_staff() then raise exception 'FORBIDDEN'; end if;
  update profiles set out_of_office = p_value where id = auth.uid();
  perform write_audit('assistant.out_of_office', 'profiles', auth.uid()::text, jsonb_build_object('value', p_value));
end $function$;

create or replace function public.guard_profile_update()
 returns trigger
 language plpgsql
 security invoker
 set search_path to 'public'
as $function$
begin
  if public._is_definer_ctx() then
    return new;
  end if;

  if public.can('staff', 'edit') then
    if new.id = auth.uid() and (
         new.id is distinct from old.id
      or new.created_at is distinct from old.created_at
      or new.active is distinct from old.active
      or new.totp_required is distinct from old.totp_required
      or new.team is distinct from old.team
      or new.office is distinct from old.office
      or new.invited_at is distinct from old.invited_at
      or new.invited_by is distinct from old.invited_by
      or new.email is distinct from old.email
    ) then
      raise exception 'FORBIDDEN: cannot alter protected profile fields on your own account';
    end if;
    return new;
  end if;

  if (to_jsonb(new) - 'full_name' - 'phone' - 'country' - 'avatar_url' - 'last_workspace' - 'assistant_history_opt_out' - 'updated_at')
     is distinct from
     (to_jsonb(old) - 'full_name' - 'phone' - 'country' - 'avatar_url' - 'last_workspace' - 'assistant_history_opt_out' - 'updated_at') then
    raise exception 'FORBIDDEN: cannot alter protected profile fields';
  end if;
  return new;
end $function$;

revoke all on function public.guard_profile_update() from public, anon, authenticated;
grant execute on function public.guard_profile_update() to service_role;

drop trigger if exists trg_guard_profile_update on public.profiles;
create trigger trg_guard_profile_update before update on public.profiles for each row execute function public.guard_profile_update();

create or replace function public.admin_set_staff_active(p_user uuid, p_active boolean)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'auth'
as $function$
declare v_ended integer := 0;
begin
  if not public.can('staff', 'edit') then raise exception 'FORBIDDEN'; end if;
  perform public.require_step_up();
  if p_user is null or p_user = auth.uid() then raise exception 'FORBIDDEN: cannot change your own active status'; end if;
  if exists (select 1 from public.user_roles where user_id = p_user and role_code = 'admin') and not public.is_admin() then
    raise exception 'FORBIDDEN: only an Admin can deactivate or reactivate an Admin';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'NOT_FOUND'; end if;

  if not p_active then
    v_ended := public.admin_end_sessions(p_user, 'Account deactivated');
    update public.profiles set active = false, out_of_office = true where id = p_user;
    update public.warehouse_staff set suspended_at = coalesce(suspended_at, now()) where user_id = p_user and suspended_at is null;
    perform public.write_audit('staff.deactivated', 'profiles', p_user::text, jsonb_build_object('ended_sessions', v_ended));
  else
    update public.profiles set active = true where id = p_user;
    perform public.write_audit('staff.reactivated', 'profiles', p_user::text, '{}'::jsonb);
  end if;
  return v_ended;
end $function$;

revoke all on function public.admin_set_staff_active(uuid, boolean) from public, anon;
grant execute on function public.admin_set_staff_active(uuid, boolean) to authenticated, service_role;

-- ───────────────────────── 2. SEC-002: distributor isolation in bulk import RPCs ─────────────────────────

create or replace function public.commit_import_run(p_run uuid, p_actor uuid default null::uuid, p_canonical text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r import_runs; s jsonb; v_sup uuid; v_sup_ext text; v jsonb; v_pid uuid; v_cat uuid; v_slug text; v_old products;
  c jsonb := jsonb_build_object('suppliers', jsonb_build_object('create',0,'update',0,'skip',0),
    'products', jsonb_build_object('create',0,'update',0,'skip',0), 'supplier_products', jsonb_build_object('create',0,'update',0,'skip',0),
    'prices', jsonb_build_object('create',0,'update',0,'skip',0,'superseded',0), 'images', jsonb_build_object('create',0,'skip',0),
    'specs', jsonb_build_object('create',0), 'review', jsonb_build_object('create',0,'skip',0));
  n int; v_price record; v_existing supplier_product_prices; v_touched uuid[] := '{}';
begin
  if p_actor is not null and (
    not has_permission(p_actor, 'products', 'edit')
    or (
      exists (select 1 from user_roles where user_id = p_actor and role_code = 'distributor')
      and not exists (select 1 from user_roles where user_id = p_actor and role_code = 'admin')
      and not exists (select 1 from user_roles ur join role_permissions rp on rp.role_code = ur.role_code
                      where ur.user_id = p_actor and rp.area = 'products' and rp.action = 'view')
    )
  ) then raise exception 'FORBIDDEN'; end if;
  if auth.uid() is not null and (not can('products', 'edit') or distributor_restricted()) then raise exception 'FORBIDDEN'; end if;
  select * into r from import_runs where id = p_run for update;
  if r.id is null then raise exception 'IMPORT_NOT_FOUND'; end if;
  if r.status = 'committed' then return r.report; end if;
  s := r.staging;
  if jsonb_array_length(coalesce(s->'errors', '[]')) > 0 then
    raise exception 'IMPORT_HAS_ERRORS: fix the % error(s) in the workbook and upload it again', jsonb_array_length(s->'errors');
  end if;

  -- supplier
  v_sup_ext := s #>> '{supplier,external_id}';
  select id into v_sup from suppliers where external_id = v_sup_ext;
  if v_sup is null then
    insert into suppliers(legal_name, country, city, contact_name, contact_email, contact_phone, verified, external_id, manufacturer_code,
                          province, handle, identity_status, notes, supplier_type)
    values (coalesce(nullif(p_canonical, ''), s #>> '{supplier,legal_name}'), s #>> '{supplier,country}', s #>> '{supplier,city}',
            s #>> '{supplier,contact_name}', s #>> '{supplier,contact_email}', s #>> '{supplier,contact_phone}', false, v_sup_ext,
            s #>> '{supplier,manufacturer_code}', s #>> '{supplier,province}', s #>> '{supplier,handle}',
            coalesce(s #>> '{supplier,status}', 'ok'), s #>> '{supplier,notes}', 'manufacturer')
    returning id into v_sup;
    c := jsonb_set(c, '{suppliers,create}', to_jsonb(1));
  else
    -- legal_name never changes from an import unless the admin picked a canonical name
    update suppliers set manufacturer_code = coalesce(s #>> '{supplier,manufacturer_code}', manufacturer_code),
           province = coalesce(s #>> '{supplier,province}', province), handle = coalesce(s #>> '{supplier,handle}', handle),
           contact_name = coalesce(s #>> '{supplier,contact_name}', contact_name), contact_email = coalesce(s #>> '{supplier,contact_email}', contact_email),
           contact_phone = coalesce(s #>> '{supplier,contact_phone}', contact_phone)
     where id = v_sup and (manufacturer_code, province, handle, contact_name, contact_email, contact_phone) is distinct from
       (coalesce(s #>> '{supplier,manufacturer_code}', manufacturer_code), coalesce(s #>> '{supplier,province}', province), coalesce(s #>> '{supplier,handle}', handle),
        coalesce(s #>> '{supplier,contact_name}', contact_name), coalesce(s #>> '{supplier,contact_email}', contact_email), coalesce(s #>> '{supplier,contact_phone}', contact_phone));
    get diagnostics n = row_count;
    c := jsonb_set(c, case when n > 0 then '{suppliers,update}' else '{suppliers,skip}' end::text[], to_jsonb(1));
  end if;
  insert into supplier_switches(supplier_id) values (v_sup) on conflict do nothing;
  for v in select * from jsonb_array_elements(coalesce(s #> '{supplier,name_variants}', '[]')) loop
    insert into supplier_name_variants(supplier_id, variant_name, variant_address, seen_in, is_canonical)
    values (v_sup, v->>'variant_name', v->>'variant_address', v->>'seen_in', false)
    on conflict (supplier_id, variant_name) do update set variant_address = excluded.variant_address, seen_in = excluded.seen_in;
  end loop;
  for v in select * from jsonb_array_elements(coalesce(s #> '{supplier,contacts}', '[]')) loop
    insert into supplier_contacts(supplier_id, name, role, phone, wechat, email, is_primary)
    values (v_sup, v->>'name', v->>'role', v->>'phone', v->>'wechat', v->>'email', coalesce((v->>'is_primary')::boolean, false))
    on conflict (supplier_id, name) do update set role = excluded.role, phone = excluded.phone, wechat = excluded.wechat,
      email = excluded.email, is_primary = excluded.is_primary;
  end loop;

  -- products (always drafts; an existing live product keeps its status)
  for v in select * from jsonb_array_elements(coalesce(s->'products', '[]')) loop
    v_cat := null;
    if coalesce(v->>'category', '') <> '' then
      select id into v_cat from categories where lower(name) = lower(v->>'category') order by level limit 1;
      if v_cat is null then
        select id into v_cat from categories where parent_id is null and slug = trim(both '-' from regexp_replace(lower(v->>'category'), '[^a-z0-9]+', '-', 'g'));
        if v_cat is null then
          insert into categories(name, slug, level, sort, active)
          values (v->>'category', trim(both '-' from regexp_replace(lower(v->>'category'), '[^a-z0-9]+', '-', 'g')), 1, 100, false)
          returning id into v_cat;
        end if;
      end if;
    end if;
    select * into v_old from products where external_id = v->>'external_id';
    if v_old.id is null then
      v_slug := left(trim(both '-' from regexp_replace(lower(coalesce(nullif(v->>'name', ''), 'product')), '[^a-z0-9]+', '-', 'g')), 76);
      if v_slug = '' then v_slug := 'product'; end if;
      v_slug := v_slug || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
      insert into products(slug, title, supplier_id, category_id, status, unit, moq, incoterm, origin_country, currency, external_id,
             factory_model, specification_raw, selling_points_raw, net_weight, product_size_mm, size_notes, colour_box_mm, carton_size_mm,
             qty_per_carton, gross_weight, listing_status, import_notes, created_by)
      values (v_slug, coalesce(nullif(v->>'name', ''), v->>'factory_model', v->>'external_id'), v_sup, v_cat, 'draft', 'pcs',
             coalesce(nullif(v->>'moq', '')::int, 1), v->>'incoterm', 'CN', 'USD', v->>'external_id', v->>'factory_model', v->>'specification_raw',
             v->>'selling_points_raw', v->>'net_weight', v->>'product_size_mm', v->>'size_notes', v->>'colour_box_mm', v->>'carton_size_mm',
             v->>'qty_per_carton', v->>'gross_weight', coalesce(v->>'listing_status', 'draft'), v->>'notes', p_actor)
      returning id into v_pid;
      c := jsonb_set(c, '{products,create}', to_jsonb((c #>> '{products,create}')::int + 1));
    else
      v_pid := v_old.id;
      update products set factory_model = v->>'factory_model', specification_raw = v->>'specification_raw',
             selling_points_raw = v->>'selling_points_raw', net_weight = v->>'net_weight', product_size_mm = v->>'product_size_mm',
             size_notes = v->>'size_notes', colour_box_mm = v->>'colour_box_mm', carton_size_mm = v->>'carton_size_mm',
             qty_per_carton = v->>'qty_per_carton', gross_weight = v->>'gross_weight', incoterm = coalesce(v->>'incoterm', incoterm),
             category_id = coalesce(v_cat, category_id), listing_status = listing_status,
             import_notes = v->>'notes',
             -- a verified name in the file replaces the title; a blank name never overwrites good copy (README rule)
             title = coalesce(nullif(v->>'name', ''), title), updated_at = now()
       where id = v_pid and (factory_model, specification_raw, selling_points_raw, net_weight, product_size_mm, size_notes, colour_box_mm,
             carton_size_mm, qty_per_carton, gross_weight, incoterm, category_id, listing_status, import_notes, title)
             is distinct from (v->>'factory_model', v->>'specification_raw', v->>'selling_points_raw', v->>'net_weight', v->>'product_size_mm',
             v->>'size_notes', v->>'colour_box_mm', v->>'carton_size_mm', v->>'qty_per_carton', v->>'gross_weight', coalesce(v->>'incoterm', incoterm),
             coalesce(v_cat, category_id), coalesce(v->>'listing_status', listing_status), v->>'notes', coalesce(nullif(v->>'name', ''), title));
      get diagnostics n = row_count;
      c := jsonb_set(c, case when n > 0 then '{products,update}' else '{products,skip}' end::text[],
             to_jsonb((c #>> (case when n > 0 then '{products,update}' else '{products,skip}' end)::text[])::int + 1));
    end if;
    -- parsed specs (raw text stays authoritative on the product)
    delete from product_specs where product_id = v_pid;
    insert into product_specs(product_id, name, value, sort)
      select v_pid, x->>'key', x->>'value', (x->>'sort')::int from jsonb_array_elements(coalesce(v->'specs', '[]')) x;
    get diagnostics n = row_count;
    c := jsonb_set(c, '{specs,create}', to_jsonb((c #>> '{specs,create}')::int + n));

    -- supplier ↔ product (a second supplier adds a row; never overwrites another supplier's row)
    insert into supplier_products(supplier_id, product_id, supplier_model, moq, exclusive_channels, exclusivity_flag, status, is_preferred)
    values (v_sup, v_pid, v->>'supplier_model', nullif(v->>'moq', '')::int, nullif(v->>'exclusive_channels', ''), nullif(v->>'exclusivity_flag', ''),
            coalesce(v->>'supplier_status', 'quoted'), not exists (select 1 from supplier_products where product_id = v_pid))
    on conflict (supplier_id, product_id) do nothing;
    get diagnostics n = row_count;
    if n > 0 then c := jsonb_set(c, '{supplier_products,create}', to_jsonb((c #>> '{supplier_products,create}')::int + 1));
    else
      update supplier_products set supplier_model = v->>'supplier_model', moq = nullif(v->>'moq', '')::int,
             exclusive_channels = nullif(v->>'exclusive_channels', ''), exclusivity_flag = nullif(v->>'exclusivity_flag', ''),
             status = coalesce(v->>'supplier_status', 'quoted'), updated_at = now()
       where supplier_id = v_sup and product_id = v_pid
         and (supplier_model, moq, exclusive_channels, exclusivity_flag, status) is distinct from
             (v->>'supplier_model', nullif(v->>'moq', '')::int, nullif(v->>'exclusive_channels', ''), nullif(v->>'exclusivity_flag', ''), coalesce(v->>'supplier_status', 'quoted'));
      get diagnostics n = row_count;
      c := jsonb_set(c, case when n > 0 then '{supplier_products,update}' else '{supplier_products,skip}' end::text[],
             to_jsonb((c #>> (case when n > 0 then '{supplier_products,update}' else '{supplier_products,skip}' end)::text[])::int + 1));
    end if;
    v_touched := v_touched || v_pid;
  end loop;

  -- prices: same key + same price → skip; same key, different price → update; new valid_from → insert and supersede older rows
  for v_price in
    select p.id pid, x->>'incoterm' incoterm, (x->>'moq_tier_min')::int moq, coalesce(x->>'variant_label', '') variant,
           (x->>'price_minor')::bigint price, coalesce(x->>'currency', 'USD') cur, (x->>'valid_from')::date vf, nullif(x->>'valid_to', '')::date vt
      from jsonb_array_elements(coalesce(s->'prices', '[]')) x join products p on p.external_id = x->>'external_id'
  loop
    select * into v_existing from supplier_product_prices
     where supplier_id = v_sup and product_id = v_price.pid and incoterm = v_price.incoterm and moq_tier_min = v_price.moq
       and variant_label = v_price.variant and valid_from = v_price.vf;
    if v_existing.id is null then
      update supplier_product_prices set is_superseded = true
       where supplier_id = v_sup and product_id = v_price.pid and incoterm = v_price.incoterm and moq_tier_min = v_price.moq
         and variant_label = v_price.variant and valid_from < v_price.vf and not is_superseded;
      get diagnostics n = row_count;
      c := jsonb_set(c, '{prices,superseded}', to_jsonb((c #>> '{prices,superseded}')::int + n));
      insert into supplier_product_prices(supplier_id, product_id, incoterm, moq_tier_min, variant_label, price_minor, currency, valid_from, valid_to)
      values (v_sup, v_price.pid, v_price.incoterm, v_price.moq, v_price.variant, v_price.price, v_price.cur, v_price.vf, v_price.vt);
      c := jsonb_set(c, '{prices,create}', to_jsonb((c #>> '{prices,create}')::int + 1));
    elsif v_existing.price_minor <> v_price.price or v_existing.currency <> v_price.cur or v_existing.valid_to is distinct from v_price.vt then
      update supplier_product_prices set price_minor = v_price.price, currency = v_price.cur, valid_to = v_price.vt where id = v_existing.id;
      c := jsonb_set(c, '{prices,update}', to_jsonb((c #>> '{prices,update}')::int + 1));
    else
      c := jsonb_set(c, '{prices,skip}', to_jsonb((c #>> '{prices,skip}')::int + 1));
    end if;
  end loop;

  -- images (already uploaded to product-media with UUID keys by the caller; keep source_file_name for round-trip match)
  for v in select * from jsonb_array_elements(coalesce(s->'images', '[]')) loop
    select id into v_pid from products where external_id = v->>'external_id';
    if v_pid is null or coalesce(v->>'url', '') = '' then continue; end if;
    if exists (
      select 1 from product_media
       where product_id = v_pid
         and (url = v->>'url'
              or source_file_name = v->>'file'
              or (string_to_array(url, '/'))[array_length(string_to_array(url, '/'), 1)] = v->>'file')
    ) then
      c := jsonb_set(c, '{images,skip}', to_jsonb((c #>> '{images,skip}')::int + 1));
    else
      insert into product_media(product_id, url, kind, sort, alt, storage_path, source_file_name)
      values (v_pid, v->>'url', 'image', coalesce((v->>'sort')::int, 1), v->>'alt', nullif(v->>'storage_path', ''), nullif(v->>'file', ''));
      update products set image_url = coalesce(image_url, v->>'url') where id = v_pid;
      c := jsonb_set(c, '{images,create}', to_jsonb((c #>> '{images,create}')::int + 1));
    end if;
  end loop;

  -- review queue
  for v in select * from jsonb_array_elements(coalesce(s->'review', '[]')) loop
    insert into import_review_items(run_id, product_id, external_id, kind, issue, evidence)
    values (p_run, (select id from products where external_id = v->>'external_id'), v->>'external_id', coalesce(v->>'kind', 'note'), v->>'issue', v->>'evidence')
    on conflict (external_id, issue) do nothing;
    get diagnostics n = row_count;
    c := jsonb_set(c, case when n > 0 then '{review,create}' else '{review,skip}' end::text[],
           to_jsonb((c #>> (case when n > 0 then '{review,create}' else '{review,skip}' end)::text[])::int + 1));
  end loop;

  -- buyer prices for every product touched
  perform recompute_sell_prices(x) from unnest(v_touched) x;

  update import_runs set status = 'committed', committed_at = now(), report = c where id = p_run;
  insert into audit_log(actor_id, action, entity, entity_id, details)
    values (coalesce(auth.uid(), p_actor), 'bulk_import_committed', 'import_runs', p_run::text, jsonb_build_object('name', r.name, 'counts', c, 'supplier', v_sup_ext));
  return c;
end $function$;

create or replace function public.submit_import_run(p_run uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare r record; v_out text; v_changed int := 0; v_already int := 0; v_failed int := 0; v_total int := 0; v_results jsonb := '{}'; v_report jsonb;
begin
  if not can('products', 'edit') or distributor_restricted() then raise exception 'FORBIDDEN: you cannot submit this import'; end if;
  if not exists (select 1 from import_runs where id = p_run and status = 'committed') then raise exception 'NOT_FOUND: committed import run not found'; end if;
  for r in select distinct s->>'external_id' sku, p.id product_id
           from import_runs ru cross join jsonb_array_elements(ru.staging->'products') s
           left join products p on p.sku_norm = upper(btrim(s->>'external_id'))
           where ru.id = p_run order by 1 loop
    v_total := v_total + 1;
    v_out := case when r.product_id is null then 'the product no longer exists' else submit_one_for_moderation(r.product_id, 'bulk import ' || p_run) end;
    if v_out = 'submitted' then v_changed := v_changed + 1; elsif v_out = 'already' then v_already := v_already + 1; else v_failed := v_failed + 1; end if;
    v_results := v_results || jsonb_build_object(r.sku, v_out);
  end loop;
  v_report := jsonb_build_object('total', v_total, 'submitted', v_changed, 'already_in_moderation', v_already, 'failed', v_failed,
    'status', case when v_failed = 0 then 'submitted' when v_changed + v_already = 0 then 'submit_failed' else 'partially_submitted' end, 'results', v_results);
  update import_runs set submit_report = v_report, submitted_at = case when v_changed > 0 then now() else submitted_at end where id = p_run;
  perform write_audit('import_run.submitted', 'import_runs', p_run::text, v_report - 'results');
  return v_report;
end $function$;

-- ───────────────────────── 3. BO-001 / FIN-017 / SOP-006: DB-level staff_approvals enforcement ─────────────────────────

create or replace function public._require_staff_approval(
  p_kind text,
  p_ref_type text,
  p_ref_id text,
  p_amount_minor bigint,
  p_currency text
) returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_limit bigint := public.staff_approval_limit_minor();
  v_usd bigint := public.staff_approval_usd(p_amount_minor, p_currency);
  v_app public.staff_approvals;
  v_after public.staff_approvals;
begin
  if v_usd <= v_limit then
    return;
  end if;
  select * into v_app
    from public.staff_approvals a
   where a.kind = p_kind
     and a.ref_type = p_ref_type
     and a.ref_id = p_ref_id
     and a.status = 'approved'
     and a.executed_at is null
     and a.approved_by is not null
     and a.approved_by <> a.requested_by
     and ((upper(a.currency) = upper(p_currency) and a.amount_minor >= p_amount_minor) or a.amount_usd_minor >= v_usd)
   order by a.decided_at desc
   limit 1
   for update;
  if v_app.id is null then
    raise exception 'SECOND_APPROVER_REQUIRED: payments over US$ % require a second Finance approver', to_char(v_limit / 100.0, 'FM999,999,990.00');
  end if;
  update public.staff_approvals
     set executed_at = now(),
         executed_by = coalesce(auth.uid(), v_app.approved_by)
   where id = v_app.id
   returning * into v_after;
  perform public.staff_approval_audit('approval.executed', v_app, v_after, null);
end $function$;

revoke all on function public._require_staff_approval(text, text, text, bigint, text) from public, anon, authenticated;
grant execute on function public._require_staff_approval(text, text, text, bigint, text) to service_role;

create or replace function public.record_payment(p_order uuid, p_amount bigint, p_method text, p_reference text, p_provider_event text default null::text)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  o record;
  v_pay uuid;
  v_purpose text;
  v_from_wallet boolean := p_method = 'wallet';
  v_debit_acct uuid;
  v_entity uuid;
begin
  perform require_step_up();
  select * into o from public.orders where id = p_order for update;
  if o is null then raise exception 'NOT_FOUND'; end if;
  if v_from_wallet then
    if o.org_id not in (select my_org_ids()) and not can('wallet','approve') then raise exception 'FORBIDDEN'; end if;
    if not setting_bool('wallet_enabled') then raise exception 'WALLET_DISABLED'; end if;
  elsif not can('finance','approve') then raise exception 'FORBIDDEN';
  end if;
  if p_provider_event is not null and exists(select 1 from public.payments where provider_event_id = p_provider_event) then
    return (select id from public.payments where provider_event_id = p_provider_event);
  end if;
  if p_amount <= 0 or o.paid_cents + p_amount > o.total_cents then raise exception 'INVALID_AMOUNT'; end if;
  if auth.uid() is not null and auth.role() <> 'service_role' and not (v_from_wallet and o.org_id in (select my_org_ids())) then
    perform public._require_staff_approval('payment', 'order', p_order::text, p_amount, o.currency);
  end if;
  v_entity := coalesce((select legal_entity_id from public.proforma_invoices where order_id = p_order order by issued_at desc limit 1), current_legal_entity_id(now()));
  v_purpose := case when o.paid_cents < o.deposit_cents then 'deposit' else 'balance' end;
  insert into public.payments(org_id, order_id, legal_entity_id, purpose, method, amount_cents, currency, reference, provider_event_id, status, matched_by, confirmed_at)
    values (o.org_id, p_order, v_entity, v_purpose, p_method, p_amount, o.currency, p_reference, p_provider_event, 'confirmed', auth.uid(), now())
    returning id into v_pay;
  if v_from_wallet then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || o.org_id, o.currency)));
    if wallet_available(o.org_id, o.currency) < p_amount then raise exception 'WALLET_INSUFFICIENT'; end if;
    v_debit_acct := wallet_account(o.org_id, o.currency);
  else
    v_debit_acct := cash_account(o.currency);
  end if;
  perform post_journal('Payment ' || coalesce(p_reference, v_pay::text) || ' · ' || o.code, jsonb_build_array(
    jsonb_build_object('account', v_debit_acct, 'debit', p_amount, 'credit', 0, 'org', case when v_from_wallet then o.org_id::text else '' end),
    jsonb_build_object('account', receivable_account(o.org_id, o.currency), 'debit', 0, 'credit', p_amount, 'org', o.org_id)
  ), 'pay:' || v_pay, 'orders', 'payment', v_pay);
  update public.orders set paid_cents = paid_cents + p_amount where id = p_order;
  insert into public.documents(org_id, legal_entity_id, doc_type, number, order_id, amount_cents, currency, status, data)
    values (o.org_id, v_entity, 'receipt', 'RCT-' || upper(substr(v_pay::text,1,8)), p_order, p_amount, o.currency, 'paid',
            jsonb_build_object('method', p_method, 'reference', p_reference, 'purpose', v_purpose, 'currency', o.currency));
  insert into public.order_events(order_id, org_id, kind, title, body) values (p_order, o.org_id, 'payment', 'Payment received',
    to_char(p_amount/100.0, 'FM999,999,990.00') || ' ' || o.currency || ' · ' || v_purpose);
  if o.status = 'deposit_pending' and o.paid_cents + p_amount >= o.deposit_cents then
    update public.orders set status = 'deposit_paid' where id = p_order;
    perform log_status('order', p_order, 'deposit_pending', 'deposit_paid', 'deposit matched');
  elsif o.status = 'balance_pending' and o.paid_cents + p_amount >= o.total_cents then
    update public.orders set status = 'balance_paid' where id = p_order;
    update public.documents set status = 'paid' where order_id = p_order and doc_type in ('commercial_invoice','proforma_invoice');
    perform log_status('order', p_order, 'balance_pending', 'balance_paid', 'balance matched');
  end if;
  perform emit_event('payment.confirmed', 'payment', v_pay, jsonb_build_object('org_id', o.org_id, 'order_id', p_order));
  return v_pay;
end $function$;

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
  v_no := 'RCT-W-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('seq_invoice')::text, 5, '0');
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

create or replace function public.confirm_topup(p_topup uuid, p_provider_event text default null::text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare t record;
begin
  perform require_step_up();
  if not can('wallet','approve') and auth.role() <> 'service_role' then raise exception 'FORBIDDEN'; end if;
  select * into t from wallet_topups where id = p_topup for update;
  if t.id is null then raise exception 'NOT_FOUND'; end if;
  if t.status = 'credited' then return; end if;
  if t.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  if auth.uid() is not null and auth.role() <> 'service_role' then
    perform public._require_staff_approval('payment', 'wallet_topup', p_topup::text, t.amount_cents, t.currency);
  end if;
  perform post_journal('Wallet top-up ' || coalesce(t.reference,''), jsonb_build_array(
    jsonb_build_object('account', cash_account(t.currency), 'debit', t.amount_cents, 'credit', 0),
    jsonb_build_object('account', wallet_account(t.org_id, t.currency), 'debit', 0, 'credit', t.amount_cents, 'org', t.org_id)
  ), coalesce('topup-evt:' || p_provider_event, 'topup:' || p_topup), null, 'wallet_topup', p_topup);
  update wallet_topups set status = 'credited' where id = p_topup;
  perform log_status('wallet_topup', p_topup, 'pending', 'credited');
  perform emit_event('wallet.updated', 'wallet_topup', p_topup, jsonb_build_object('org_id', t.org_id, 'currency', t.currency));
end $function$;

create or replace function public.pay_service_proforma(p_document uuid, p_amount bigint, p_method text, p_reference text default null::text, p_idempotency_key text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  d public.documents;
  v_key text;
  e public.document_payments;
  v_rule text;
  v_pay uuid;
  v_j uuid;
  v_inv uuid;
  v_full boolean;
  v_debit uuid;
  v_entity uuid;
  v_service_role boolean := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role';
begin
  if p_method not in ('wallet', 'bank_transfer') then raise exception 'PAYMENT_METHOD_UNKNOWN: %', p_method; end if;
  v_key := coalesce(nullif(btrim(coalesce(p_idempotency_key, '')), ''),
                    case when p_method = 'bank_transfer' and nullif(btrim(coalesce(p_reference, '')), '') is not null then 'bank:' || upper(btrim(p_reference)) end);
  if v_key is null then raise exception 'IDEMPOTENCY_KEY_REQUIRED: send one key per payment (a repeated request with the same key is not charged twice)'; end if;
  select * into e from public.document_payments where idempotency_key = v_key;
  if found then return jsonb_build_object('payment_id', e.id, 'invoice_id', e.invoice_id, 'repeated', true); end if;

  select * into d from public.documents where id = p_document for update;
  if d.id is null or d.doc_type <> 'proforma_invoice' or d.order_id is not null then raise exception 'NOT_A_SERVICE_PROFORMA'; end if;
  select * into e from public.document_payments where idempotency_key = v_key;
  if found then return jsonb_build_object('payment_id', e.id, 'invoice_id', e.invoice_id, 'repeated', true); end if;

  if p_method = 'wallet' then
    if not (v_service_role or d.org_id in (select my_org_ids()) or can('wallet', 'approve')) then raise exception 'FORBIDDEN'; end if;
    if not setting_bool('wallet_enabled') then raise exception 'WALLET_DISABLED'; end if;
  else
    if not (v_service_role or can('finance', 'approve')) then raise exception 'FORBIDDEN'; end if;
    perform require_step_up();
  end if;
  if coalesce(d.status, '') in ('invoiced', 'paid') then raise exception 'PROFORMA_ALREADY_PAID: % is already paid', d.number; end if;
  if coalesce(d.status, '') in ('void', 'cancelled') then raise exception 'PROFORMA_CANCELLED'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > coalesce(d.amount_cents, 0) - d.paid_cents then
    raise exception 'INVALID_AMOUNT: % is more than the % still to pay', p_amount, coalesce(d.amount_cents, 0) - d.paid_cents;
  end if;

  if not v_service_role and auth.uid() is not null and (p_method <> 'wallet' or d.org_id not in (select my_org_ids())) then
    perform public._require_staff_approval('payment', 'document', p_document::text, p_amount, d.currency);
  end if;

  if p_method = 'wallet' then
    perform pg_advisory_xact_lock(hashtext(acct_code('wallet:' || d.org_id, d.currency)));
    if wallet_available(d.org_id, d.currency) < p_amount then raise exception 'WALLET_INSUFFICIENT'; end if;
    v_debit := wallet_account(d.org_id, d.currency);
  else
    v_debit := cash_account(d.currency);
  end if;

  v_entity := coalesce(d.legal_entity_id, current_legal_entity_id(d.created_at));
  insert into public.document_payments(document_id, org_id, legal_entity_id, amount_cents, currency, method, reference, idempotency_key, created_by)
  values (d.id, d.org_id, v_entity, p_amount, d.currency, p_method, nullif(btrim(coalesce(p_reference, '')), ''), v_key, auth.uid())
  returning id into v_pay;

  v_j := post_journal('Payment ' || coalesce(nullif(btrim(coalesce(p_reference, '')), ''), v_key) || ' · ' || d.number, jsonb_build_array(
           jsonb_build_object('account', v_debit, 'debit', p_amount, 'credit', 0, 'org', case when p_method = 'wallet' then d.org_id::text else '' end),
           jsonb_build_object('account', receivable_account(d.org_id, d.currency), 'debit', 0, 'credit', p_amount, 'org', d.org_id)
         ), 'docpay:' || v_pay, coalesce(nullif(d.data ->> 'service', ''), 'service_fees'), 'document', d.id);
  update public.document_payments set journal_id = v_j where id = v_pay;
  update public.documents set paid_cents = paid_cents + p_amount where id = d.id;
  v_full := d.paid_cents + p_amount >= coalesce(d.amount_cents, 0);

  v_rule := coalesce(setting('invoicing.service_proforma_rule') #>> '{}', 'on_full_payment');
  if v_rule = 'per_payment' then
    v_inv := issue_proforma_tax_invoice(d.id, p_amount, 'payment');
    update public.document_payments set invoice_id = v_inv where id = v_pay;
  elsif v_full then
    v_inv := issue_proforma_tax_invoice(d.id, coalesce(d.amount_cents, 0), 'full');
    update public.document_payments set invoice_id = v_inv where document_id = d.id and invoice_id is null;
  end if;
  update public.documents set status = case when v_full then 'invoiced' else 'part_paid' end where id = d.id;
  perform write_audit('proforma.payment', 'documents', d.id::text,
    jsonb_build_object('number', d.number, 'amount_cents', p_amount, 'method', p_method, 'fully_paid', v_full, 'invoice_id', v_inv, 'rule', v_rule));
  perform emit_event('payment.confirmed', 'document', d.id, jsonb_build_object('org_id', d.org_id, 'document', d.number, 'fully_paid', v_full));
  return jsonb_build_object('payment_id', v_pay, 'invoice_id', v_inv, 'fully_paid', v_full, 'repeated', false);
end $function$;

-- ───────────────────────── 4. WH-001: block direct inbound / adjust_in / adjust_out unless internal or service_role ─────────────────────────

create or replace function public.record_warehouse_stock_movement(p_item_id uuid, p_kind text, p_qty integer, p_reason text, p_warehouse_id text default default_warehouse_code(), p_store_order_id uuid default null::uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_wh text := coalesce(nullif(btrim(p_warehouse_id), ''), public.default_warehouse_code());
  v_kind text := lower(btrim(coalesce(p_kind, '')));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_internal boolean := coalesce(current_setting('octopus.wh_internal', true), '') = 'true';
  v_wo uuid;
  v_used integer;
  v_cur public.warehouse_stock;
  v_existing public.warehouse_stock_movements;
  v_res_mov public.warehouse_stock_movements;
  v_oh_delta integer;
  v_res_delta integer;
  v_mov_id uuid;
begin
  -- W3a: a warehouse order (wh_orders) is passed only by the wh_* functions, with the internal flag
  if v_internal and p_store_order_id is null then
    v_wo := nullif(current_setting('octopus.wh_order_id', true), '')::uuid;
  end if;

  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role' then
    null;
  elsif not (
    (v_internal and (is_staff() or public.warehouse_can_edit() or (v_wo is not null and exists (
      select 1 from public.wh_orders o where o.id = v_wo and o.org_id is not null and public.wh_is_client_member(o.org_id)))))
    or (v_kind in ('reserve', 'release', 'pick') and public.warehouse_can_edit())
  ) then
    raise exception 'FORBIDDEN: direct stock edits are blocked — use count-in or two-person stock counts';
  end if;

  if p_item_id is null or p_qty is null or p_qty <= 0 or v_reason is null then
    raise exception 'INVALID_MOVEMENT: item_id, positive qty, and non-empty reason are required';
  end if;

  if v_kind not in ('inbound', 'adjust_in', 'adjust_out', 'reserve', 'release', 'pick') then
    raise exception 'INVALID_MOVEMENT_KIND: %', v_kind;
  end if;

  if v_kind in ('reserve', 'release', 'pick') and p_store_order_id is null and v_wo is null then
    raise exception 'STORE_ORDER_REQUIRED: % movement requires store_order_id', v_kind;
  end if;
  if v_kind not in ('reserve', 'release', 'pick') then
    v_wo := null;
  end if;

  -- Ensure warehouse_stock row exists, then lock it FOR UPDATE
  perform set_config('octopus.allow_warehouse_stock_sync', 'true', true);
  begin
    insert into public.warehouse_stock (warehouse_id, item_id, on_hand_qty, reserved_qty)
    values (v_wh, p_item_id, 0, 0)
    on conflict (warehouse_id, item_id) do nothing;
  exception when others then
    perform set_config('octopus.allow_warehouse_stock_sync', '', true);
    raise;
  end;
  perform set_config('octopus.allow_warehouse_stock_sync', '', true);

  select * into v_cur
    from public.warehouse_stock
   where warehouse_id = v_wh and item_id = p_item_id
   for update;

  if v_wo is not null then
    -- warehouse order: one reservation per warehouse + item; picks and releases consume it, possibly in parts
    if v_kind = 'reserve' then
      select * into v_existing
        from public.warehouse_stock_movements
       where warehouse_id = v_wh and item_id = p_item_id and wh_order_id = v_wo and kind = 'reserve'
       limit 1;
      if v_existing.id is not null then
        return jsonb_build_object(
          'idempotent', true,
          'movement_id', v_existing.id,
          'warehouse_id', v_wh,
          'item_id', p_item_id,
          'on_hand_qty', v_cur.on_hand_qty,
          'reserved_qty', v_cur.reserved_qty,
          'available_qty', v_cur.on_hand_qty - v_cur.reserved_qty
        );
      end if;
    else
      select * into v_res_mov
        from public.warehouse_stock_movements
       where warehouse_id = v_wh and item_id = p_item_id and wh_order_id = v_wo and kind = 'reserve'
       limit 1;
      if v_res_mov.id is null then
        raise exception 'NO_ACTIVE_RESERVATION: no reserve movement found for warehouse order %', v_wo;
      end if;
      select coalesce(sum(qty), 0) into v_used
        from public.warehouse_stock_movements
       where warehouse_id = v_wh and item_id = p_item_id and wh_order_id = v_wo and kind in ('release', 'pick');
      if v_used + p_qty > v_res_mov.qty then
        raise exception 'RESERVATION_EXCEEDED: % of % reserved unit(s) already picked or released; % more requested', v_used, v_res_mov.qty, p_qty;
      end if;
    end if;
  else
    -- Idempotency check for order-scoped movements (reserve / release / pick)
    if p_store_order_id is not null then
      select * into v_existing
        from public.warehouse_stock_movements
       where warehouse_id = v_wh
         and item_id = p_item_id
         and store_order_id = p_store_order_id
         and kind = v_kind
       limit 1;

      if v_existing.id is not null then
        return jsonb_build_object(
          'idempotent', true,
          'movement_id', v_existing.id,
          'warehouse_id', v_wh,
          'item_id', p_item_id,
          'on_hand_qty', v_cur.on_hand_qty,
          'reserved_qty', v_cur.reserved_qty,
          'available_qty', v_cur.on_hand_qty - v_cur.reserved_qty
        );
      end if;
    end if;

    if v_kind in ('release', 'pick') then
      select * into v_res_mov
        from public.warehouse_stock_movements
       where warehouse_id = v_wh
         and item_id = p_item_id
         and store_order_id = p_store_order_id
         and kind = 'reserve'
       limit 1;

      if v_res_mov.id is null then
        raise exception 'NO_ACTIVE_RESERVATION: no reserve movement found for order %', p_store_order_id;
      end if;

      if exists (
        select 1
          from public.warehouse_stock_movements
         where warehouse_id = v_wh
           and item_id = p_item_id
           and store_order_id = p_store_order_id
           and kind in ('release', 'pick')
      ) then
        raise exception 'RESERVATION_ALREADY_CONSUMED: reservation for order % was already released or picked', p_store_order_id;
      end if;

      if p_qty <> v_res_mov.qty then
        raise exception 'RESERVATION_QTY_MISMATCH: expected reserved qty %, got %', v_res_mov.qty, p_qty;
      end if;
    end if;
  end if;

  case v_kind
    when 'inbound' then v_oh_delta := p_qty; v_res_delta := 0;
    when 'adjust_in' then v_oh_delta := p_qty; v_res_delta := 0;
    when 'adjust_out' then
      if (v_cur.on_hand_qty - v_cur.reserved_qty) < p_qty then
        raise exception 'INSUFFICIENT_AVAILABLE_STOCK: available %, requested adjust_out %', (v_cur.on_hand_qty - v_cur.reserved_qty), p_qty;
      end if;
      v_oh_delta := -p_qty; v_res_delta := 0;
    when 'reserve' then
      if (v_cur.on_hand_qty - v_cur.reserved_qty) < p_qty then
        raise exception 'INSUFFICIENT_AVAILABLE_STOCK: available %, requested reserve %', (v_cur.on_hand_qty - v_cur.reserved_qty), p_qty;
      end if;
      v_oh_delta := 0; v_res_delta := p_qty;
    when 'release' then
      v_oh_delta := 0; v_res_delta := -p_qty;
    when 'pick' then
      v_oh_delta := -p_qty; v_res_delta := -p_qty;
  end case;

  perform set_config('octopus.allow_warehouse_stock_sync', 'true', true);
  begin
    update public.warehouse_stock
       set on_hand_qty = on_hand_qty + v_oh_delta,
           reserved_qty = reserved_qty + v_res_delta,
           updated_at = now()
     where warehouse_id = v_wh and item_id = p_item_id
     returning * into v_cur;
  exception when others then
    perform set_config('octopus.allow_warehouse_stock_sync', '', true);
    raise;
  end;
  perform set_config('octopus.allow_warehouse_stock_sync', '', true);

  insert into public.warehouse_stock_movements (
    warehouse_id,
    item_id,
    kind,
    qty,
    on_hand_delta,
    reserved_delta,
    store_order_id,
    wh_order_id,
    reason,
    actor_id
  ) values (
    v_wh,
    p_item_id,
    v_kind,
    p_qty,
    v_oh_delta,
    v_res_delta,
    p_store_order_id,
    v_wo,
    v_reason,
    auth.uid()
  )
  returning id into v_mov_id;

  perform write_audit(
    'warehouse_stock.' || v_kind,
    'warehouse_stock',
    v_wh || ':' || p_item_id::text,
    jsonb_build_object(
      'movement_id', v_mov_id,
      'qty', p_qty,
      'on_hand_qty', v_cur.on_hand_qty,
      'reserved_qty', v_cur.reserved_qty,
      'store_order_id', p_store_order_id,
      'wh_order_id', v_wo,
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'idempotent', false,
    'movement_id', v_mov_id,
    'warehouse_id', v_wh,
    'item_id', p_item_id,
    'on_hand_qty', v_cur.on_hand_qty,
    'reserved_qty', v_cur.reserved_qty,
    'available_qty', v_cur.on_hand_qty - v_cur.reserved_qty
  );
end $function$;

-- ───────────────────────── 5. SRC-006: two-person supplier verification gate ─────────────────────────

create table if not exists public.supplier_verification_requests (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.suppliers(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  requested_by uuid not null references auth.users(id) on delete restrict,
  requested_at timestamptz not null default now(),
  request_note text,
  approved_by uuid references auth.users(id) on delete restrict,
  decided_at timestamptz,
  decision_note text,
  constraint supplier_verif_two_person check (approved_by is null or approved_by <> requested_by)
);
create unique index if not exists supplier_verif_one_pending on public.supplier_verification_requests (supplier_id) where status = 'pending';
create index if not exists supplier_verif_supplier_idx on public.supplier_verification_requests (supplier_id, requested_at desc);

alter table public.supplier_verification_requests enable row level security;
revoke all on table public.supplier_verification_requests from public, anon, authenticated;
grant all on table public.supplier_verification_requests to service_role;
grant select (id, supplier_id, status, requested_by, requested_at, request_note, approved_by, decided_at, decision_note)
  on table public.supplier_verification_requests to authenticated;

drop policy if exists supplier_verif_staff_read on public.supplier_verification_requests;
create policy supplier_verif_staff_read on public.supplier_verification_requests
  for select to authenticated using (public.can('suppliers', 'view'));

create or replace function public.guard_supplier_verified()
 returns trigger
 language plpgsql
 security invoker
 set search_path to 'public'
as $function$
begin
  if public._is_definer_ctx() then
    return new;
  end if;
  if (tg_op = 'INSERT' and coalesce(new.verified, false))
     or (tg_op = 'UPDATE' and coalesce(new.verified, false) and not coalesce(old.verified, false)) then
    raise exception 'SECOND_PERSON_REQUIRED: supplier verification requires two-person approval';
  end if;
  return new;
end $function$;

revoke all on function public.guard_supplier_verified() from public, anon, authenticated;
grant execute on function public.guard_supplier_verified() to service_role;

drop trigger if exists trg_guard_supplier_verified on public.suppliers;
create trigger trg_guard_supplier_verified before insert or update on public.suppliers for each row execute function public.guard_supplier_verified();

create or replace function public.request_supplier_verification(p_supplier uuid, p_note text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  s public.suppliers;
  e public.supplier_verification_requests;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_row public.supplier_verification_requests;
begin
  if not (public.can('suppliers', 'edit') or public.can('suppliers', 'approve')) then
    raise exception 'FORBIDDEN';
  end if;
  select * into s from public.suppliers where id = p_supplier for update;
  if s.id is null then raise exception 'NOT_FOUND'; end if;
  if s.verified then raise exception 'ALREADY_VERIFIED: supplier is already verified'; end if;

  select * into e from public.supplier_verification_requests where supplier_id = p_supplier and status = 'pending' for update;
  if e.id is not null then
    return jsonb_build_object('id', e.id, 'supplier_id', p_supplier, 'status', 'pending', 'requested_by', e.requested_by, 'duplicate', true);
  end if;

  insert into public.supplier_verification_requests (supplier_id, status, requested_by, request_note)
  values (p_supplier, 'pending', auth.uid(), v_note)
  returning * into v_row;

  perform public.write_audit('supplier.verification_requested', 'suppliers', p_supplier::text,
    jsonb_build_object('request_id', v_row.id, 'note', v_note));
  return jsonb_build_object('id', v_row.id, 'supplier_id', p_supplier, 'status', 'pending', 'requested_by', v_row.requested_by, 'duplicate', false);
end $function$;

revoke all on function public.request_supplier_verification(uuid, text) from public, anon;
grant execute on function public.request_supplier_verification(uuid, text) to authenticated, service_role;

create or replace function public.approve_supplier_verification(p_supplier uuid, p_approve boolean, p_note text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  s public.suppliers;
  r public.supplier_verification_requests;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.can('suppliers', 'approve') then
    raise exception 'FORBIDDEN: requires suppliers:approve permission';
  end if;
  select * into s from public.suppliers where id = p_supplier for update;
  if s.id is null then raise exception 'NOT_FOUND'; end if;

  select * into r from public.supplier_verification_requests where supplier_id = p_supplier and status = 'pending' for update;
  if r.id is null then raise exception 'NOT_FOUND: request supplier verification first'; end if;
  if r.requested_by = auth.uid() then
    raise exception 'SECOND_PERSON_REQUIRED: a different colleague must decide this verification';
  end if;
  if p_approve is null then raise exception 'INVALID_DECISION'; end if;

  if not p_approve then
    if v_note is null then raise exception 'REASON_REQUIRED: enter why verification was rejected'; end if;
    update public.supplier_verification_requests
       set status = 'rejected', approved_by = auth.uid(), decided_at = now(), decision_note = v_note
     where id = r.id;
    perform public.write_audit('supplier.verification_rejected', 'suppliers', p_supplier::text,
      jsonb_build_object('request_id', r.id, 'note', v_note));
    return jsonb_build_object('id', r.id, 'supplier_id', p_supplier, 'status', 'rejected', 'verified', s.verified);
  end if;

  update public.supplier_verification_requests
     set status = 'approved', approved_by = auth.uid(), decided_at = now(), decision_note = v_note
   where id = r.id;
  update public.suppliers set verified = true where id = p_supplier;
  perform public.write_audit('supplier.verified', 'suppliers', p_supplier::text,
    jsonb_build_object('request_id', r.id, 'requested_by', r.requested_by, 'approved_by', auth.uid(), 'note', v_note));
  return jsonb_build_object('id', r.id, 'supplier_id', p_supplier, 'status', 'approved', 'verified', true);
end $function$;

revoke all on function public.approve_supplier_verification(uuid, boolean, text) from public, anon;
grant execute on function public.approve_supplier_verification(uuid, boolean, text) to authenticated, service_role;
