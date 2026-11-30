-- 20261101000273_brand_project_fields.sql
-- QA BUG-3 / BUG-5 (owner 30 Nov): real columns for the Make My Brand fields that only lived inside the free-text note.
--   brand_name, needed_by, artwork_route ('send_ready' | 'design_for_me' | 'logo_only'), brand_carriers (what carries the
--   brand, e.g. {Product print, Retail box}). Colourway keeps using the existing `colours` column.
-- create_brand_project now stores them, requires brand_name + artwork_route, and rejects a needed_by in the past.
-- No table CHECK on needed_by >= today: existing rows (and old dates) must stay valid; the rule lives in the function.
-- Customers read brand_projects through column grants (migration 195), so the new columns are granted explicitly.
-- No data is changed here (the backfill of the 3 recoverable live projects is a separate, reviewed script).
-- Down: supabase/migrations/down/20261101000273_brand_project_fields.down.sql

alter table brand_projects add column if not exists brand_name text check (brand_name is null or length(brand_name) <= 120);
alter table brand_projects add column if not exists needed_by date;
alter table brand_projects add column if not exists artwork_route text check (artwork_route is null or artwork_route in ('send_ready', 'design_for_me', 'logo_only'));
alter table brand_projects add column if not exists brand_carriers text[] not null default '{}';

grant select (brand_name, needed_by, artwork_route, brand_carriers) on brand_projects to authenticated;

create or replace function create_brand_project(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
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

  v_ref := 'MB-' || lpad(nextval('brand_project_seq')::text, 4, '0');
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
end $$;
revoke all on function create_brand_project(jsonb) from public, anon;

grant execute on function create_brand_project(jsonb) to authenticated;
