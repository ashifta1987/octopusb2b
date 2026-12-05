-- 300 · Editable item-master shipping and customs data, with arithmetic validation, propagation and an audit trail.
-- Until now the Sourcing figures (net weight, product size, retail box, carton size, units per carton, carton gross weight,
-- origin, HS code, MOQ) could not be corrected anywhere; every linked dropship product inherited a wrong supplier sheet.
--   · item_master gains NUMBERS for the product size and the carton (the free text stays on products as the supplier wrote it,
--     rewritten in normalised form when staff correct it); net weight = weight_g, retail box = box_*_cm (as before)
--   · im_shipping_check(item, input) parses free text strictly ("285G", "23.5kg", "70*80*175mm", "63个/箱") — never guesses;
--     refuses impossible data with the arithmetic shown; warns when the carton is > 40% heavier than its contents
--   · im_save_shipping(item, input, reason, accept_warning): sourcing staff and above only (can('products','edit')); writes
--     the item and every dropship item linked to it, recomputes billed weight and the cached route shipping / duty
--     estimates, notifies each affected product's owner, and records old → new per field with who, when and the reason
--   · item_master_changes: the audit trail (staff read only)

-- ───────── 1. numbers for product size and carton ─────────
alter table public.item_master add column if not exists product_l_cm numeric(8,2) check (product_l_cm is null or product_l_cm > 0);
alter table public.item_master add column if not exists product_w_cm numeric(8,2) check (product_w_cm is null or product_w_cm > 0);
alter table public.item_master add column if not exists product_h_cm numeric(8,2) check (product_h_cm is null or product_h_cm > 0);
alter table public.item_master add column if not exists carton_l_cm numeric(8,2) check (carton_l_cm is null or carton_l_cm > 0);
alter table public.item_master add column if not exists carton_w_cm numeric(8,2) check (carton_w_cm is null or carton_w_cm > 0);
alter table public.item_master add column if not exists carton_h_cm numeric(8,2) check (carton_h_cm is null or carton_h_cm > 0);
alter table public.item_master add column if not exists qty_per_carton integer check (qty_per_carton is null or qty_per_carton between 1 and 100000);
alter table public.item_master add column if not exists carton_gross_g integer check (carton_gross_g is null or carton_gross_g > 0);
grant select (product_l_cm, product_w_cm, product_h_cm, carton_l_cm, carton_w_cm, carton_h_cm, qty_per_carton, carton_gross_g)
  on public.item_master to authenticated;

-- ───────── 2. strict readers (store numbers; an unreadable value is refused with the raw text, never guessed) ─────────
create or replace function public.im_parse_qty(p_raw text)
returns integer language plpgsql immutable set search_path = public as $$
declare v_m text[]; v_n numeric;
begin
  if nullif(btrim(coalesce(p_raw, '')), '') is null then return null; end if;
  v_m := regexp_match(btrim(p_raw), '^([0-9]+)\s*(?:(?:pcs|pc|units?|个|只|件)\s*(?:/|per)?\s*(?:ctns?|cartons?|箱)?)?$', 'i');
  if v_m is null then return null; end if;
  v_n := v_m[1]::numeric;
  if v_n < 1 or v_n > 100000 then return null; end if;
  return v_n::integer;
end $$;

create or replace function public.im_parse_moq(p_raw text)
returns integer language plpgsql immutable set search_path = public as $$
declare v_m text[];
begin
  if nullif(btrim(coalesce(p_raw, '')), '') is null then return null; end if;
  v_m := regexp_match(btrim(p_raw), '^([0-9]+)\s*(?:pcs|pc|units?|个|只|件)?$', 'i');
  if v_m is null or v_m[1]::numeric < 1 or v_m[1]::numeric > 10000000 then return null; end if;
  return v_m[1]::integer;
end $$;

create or replace function public.im_parse_hs(p_raw text)
returns text language plpgsql immutable set search_path = public as $$
declare v text := regexp_replace(coalesce(p_raw, ''), '[\s.]', '', 'g');
begin
  if v = '' then return null; end if;
  if v !~ '^[0-9]{4,10}$' or length(v) % 2 = 1 then return null; end if;   -- 4, 6, 8 or 10 digits
  return v;
end $$;

create or replace function public.im_parse_country(p_raw text)
returns char(2) language plpgsql immutable set search_path = public as $$
declare v text := upper(btrim(coalesce(p_raw, '')));
begin
  if v in ('CHINA', '中国') then v := 'CN'; end if;
  if v !~ '^[A-Z]{2}$' then return null; end if;
  return v::char(2);
end $$;

revoke all on function public.im_parse_qty(text) from public, anon;
revoke all on function public.im_parse_moq(text) from public, anon;
revoke all on function public.im_parse_hs(text) from public, anon;
revoke all on function public.im_parse_country(text) from public, anon;
grant execute on function public.im_parse_qty(text) to authenticated, service_role;
grant execute on function public.im_parse_moq(text) to authenticated, service_role;
grant execute on function public.im_parse_hs(text) to authenticated, service_role;
grant execute on function public.im_parse_country(text) to authenticated, service_role;
grant execute on function public.sourcing_strict_weight_g(text) to authenticated;
grant execute on function public.sourcing_strict_box_cm(text) to authenticated;

-- backfill the new numbers from the Sourcing free text where it reads cleanly (nothing guessed; unreadable stays empty)
update public.item_master im
   set product_l_cm = ps.l_cm, product_w_cm = ps.w_cm, product_h_cm = ps.h_cm
  from public.products p cross join lateral public.sourcing_strict_box_cm(p.product_size_mm) ps
 where p.item_id = im.id and im.product_l_cm is null and ps.l_cm is not null;
update public.item_master im
   set carton_l_cm = cs.l_cm, carton_w_cm = cs.w_cm, carton_h_cm = cs.h_cm
  from public.products p cross join lateral public.sourcing_strict_box_cm(p.carton_size_mm) cs
 where p.item_id = im.id and im.carton_l_cm is null and cs.l_cm is not null;
update public.item_master im
   set qty_per_carton = coalesce(im.qty_per_carton, public.im_parse_qty(p.qty_per_carton)),
       carton_gross_g = coalesce(im.carton_gross_g, public.sourcing_strict_weight_g(p.gross_weight))
  from public.products p
 where p.item_id = im.id and (im.qty_per_carton is null or im.carton_gross_g is null);

-- ───────── 3. audit trail ─────────
create table if not exists public.item_master_changes (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.item_master(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  field text not null,
  old_value text,
  new_value text,
  raw_input text,
  reason text not null check (length(btrim(reason)) between 5 and 1000),
  affected_products integer not null default 0,
  changed_by uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now()
);
create index if not exists item_master_changes_item_idx on public.item_master_changes (item_id, changed_at desc);
create index if not exists item_master_changes_product_idx on public.item_master_changes (product_id);
create index if not exists item_master_changes_by_idx on public.item_master_changes (changed_by);
comment on table public.item_master_changes is 'Every correction of item-master shipping / customs data: field, old → new, the raw text typed, who, when and why. Append-only.';
alter table public.item_master_changes enable row level security;
drop policy if exists item_master_changes_staff_read on public.item_master_changes;
create policy item_master_changes_staff_read on public.item_master_changes for select to authenticated
  using (public.is_staff() and not public.distributor_restricted());
revoke all on public.item_master_changes from public, anon, authenticated;
grant select on public.item_master_changes to authenticated;
grant select, insert on public.item_master_changes to service_role;

create or replace function public.item_master_changes_immutable()
returns trigger language plpgsql set search_path = public as $$
begin
  -- the one write allowed: a deleted staff user's id becomes NULL (ON DELETE SET NULL) — everything else is fixed (lesson of 294)
  if tg_op = 'UPDATE' and new.changed_by is null and old.changed_by is not null
     and (to_jsonb(new) - 'changed_by') = (to_jsonb(old) - 'changed_by') then
    return new;
  end if;
  raise exception 'AUDIT_IMMUTABLE: the item-master change log is append-only';
end $$;
revoke all on function public.item_master_changes_immutable() from public, anon, authenticated;
drop trigger if exists trg_item_master_changes_immutable on public.item_master_changes;
create trigger trg_item_master_changes_immutable before update or delete on public.item_master_changes
  for each row when (current_setting('octopus.audit_cascade', true) is distinct from 'true')
  execute function public.item_master_changes_immutable();

-- ───────── 4. the items and dropship products a Sourcing item feeds ─────────
create or replace function public.im_linked_items(p_item uuid)
returns uuid[] language sql stable security definer set search_path = public as $$
  select array_agg(distinct x) from (
    select p_item as x
    union
    select dv.item_id from public.products p join public.supplier_products sp on sp.product_id = p.id
      join public.dropship_variants dv on dv.supplier_product_id = sp.id
     where p.item_id = p_item and dv.item_id is not null) q
$$;
revoke all on function public.im_linked_items(uuid) from public, anon, authenticated;
grant execute on function public.im_linked_items(uuid) to service_role;

create or replace function public.im_guard()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not (auth.uid() is not null and public.is_staff() and not public.distributor_restricted() and public.can('products', 'edit')) then
    raise exception 'FORBIDDEN: only Sourcing staff can correct item shipping and customs data';
  end if;
end $$;
revoke all on function public.im_guard() from public, anon, authenticated;
grant execute on function public.im_guard() to service_role;

-- ───────── 5. check (parse + arithmetic) — used for the preview and again inside the save ─────────
-- p_input keys (all optional; a missing key keeps the current value, an empty string clears it):
--   net_weight, product_size, retail_box, carton_size, qty_per_carton, gross_weight, origin_country, hs_code, moq
create or replace function public.im_shipping_check(p_item uuid, p_input jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  im public.item_master;
  p public.products;
  v_net integer; v_gross integer; v_qty integer; v_moq integer; v_hs text; v_oc char(2);
  pl numeric; pw numeric; ph numeric; bl numeric; bw numeric; bh numeric; cl numeric; cw numeric; ch numeric;
  r record;
  v_errors jsonb := '[]'::jsonb;
  v_warn jsonb := '[]'::jsonb;
  v_raw text;
  v_pvol numeric; v_bvol numeric; v_cvol numeric;
  v_items uuid[];
  v_products jsonb;
begin
  perform public.im_guard();
  select * into im from public.item_master where id = p_item;
  if im.id is null then raise exception 'NOT_FOUND'; end if;
  select * into p from public.products where item_id = im.id limit 1;
  v_net := im.weight_g; v_gross := im.carton_gross_g; v_qty := im.qty_per_carton; v_hs := im.hs_code; v_oc := im.origin_country;
  v_moq := p.moq;
  pl := im.product_l_cm; pw := im.product_w_cm; ph := im.product_h_cm;
  bl := im.box_l_cm; bw := im.box_w_cm; bh := im.box_h_cm;
  cl := im.carton_l_cm; cw := im.carton_w_cm; ch := im.carton_h_cm;

  -- parse each field typed (never guess: unreadable → refused with the raw text)
  if p_input ? 'net_weight' then
    v_raw := btrim(coalesce(p_input ->> 'net_weight', ''));
    v_net := case when v_raw = '' then null else public.sourcing_strict_weight_g(v_raw) end;
    if v_raw <> '' and v_net is null then v_errors := v_errors || jsonb_build_array(format('Net weight: can''t read "%s" — write it with a unit, e.g. 285g or 0.285kg.', v_raw)); end if;
  end if;
  if p_input ? 'gross_weight' then
    v_raw := btrim(coalesce(p_input ->> 'gross_weight', ''));
    v_gross := case when v_raw = '' then null else public.sourcing_strict_weight_g(v_raw) end;
    if v_raw <> '' and v_gross is null then v_errors := v_errors || jsonb_build_array(format('Carton gross weight: can''t read "%s" — write it with a unit, e.g. 23.5kg.', v_raw)); end if;
  end if;
  if p_input ? 'qty_per_carton' then
    v_raw := btrim(coalesce(p_input ->> 'qty_per_carton', ''));
    v_qty := case when v_raw = '' then null else public.im_parse_qty(v_raw) end;
    if v_raw <> '' and v_qty is null then v_errors := v_errors || jsonb_build_array(format('Units per carton: can''t read "%s" — e.g. 75, 75pcs/CTN or 63个/箱.', v_raw)); end if;
  end if;
  if p_input ? 'moq' then
    v_raw := btrim(coalesce(p_input ->> 'moq', ''));
    v_moq := case when v_raw = '' then null else public.im_parse_moq(v_raw) end;
    if v_raw <> '' and v_moq is null then v_errors := v_errors || jsonb_build_array(format('MOQ: can''t read "%s" — a whole number of units, e.g. 3000.', v_raw)); end if;
  end if;
  if p_input ? 'hs_code' then
    v_raw := btrim(coalesce(p_input ->> 'hs_code', ''));
    v_hs := case when v_raw = '' then null else public.im_parse_hs(v_raw) end;
    if v_raw <> '' and v_hs is null then v_errors := v_errors || jsonb_build_array(format('HS code: can''t read "%s" — 4, 6, 8 or 10 digits.', v_raw)); end if;
  end if;
  if p_input ? 'origin_country' then
    v_raw := btrim(coalesce(p_input ->> 'origin_country', ''));
    v_oc := case when v_raw = '' then null else public.im_parse_country(v_raw) end;
    if v_raw <> '' and v_oc is null then v_errors := v_errors || jsonb_build_array(format('Origin: can''t read "%s" — the 2-letter country code, e.g. CN.', v_raw)); end if;
  end if;
  if p_input ? 'product_size' then
    v_raw := btrim(coalesce(p_input ->> 'product_size', ''));
    select * into r from public.sourcing_strict_box_cm(nullif(v_raw, ''));
    pl := r.l_cm; pw := r.w_cm; ph := r.h_cm;
    if v_raw <> '' and r.l_cm is null then v_errors := v_errors || jsonb_build_array(format('Product size: can''t read "%s" — e.g. 70*80*175mm or 7*8*17.5cm.', v_raw)); end if;
  end if;
  if p_input ? 'retail_box' then
    v_raw := btrim(coalesce(p_input ->> 'retail_box', ''));
    select * into r from public.sourcing_strict_box_cm(nullif(v_raw, ''));
    bl := r.l_cm; bw := r.w_cm; bh := r.h_cm;
    if v_raw <> '' and r.l_cm is null then v_errors := v_errors || jsonb_build_array(format('Retail box: can''t read "%s" — e.g. 68*63*175mm.', v_raw)); end if;
  end if;
  if p_input ? 'carton_size' then
    v_raw := btrim(coalesce(p_input ->> 'carton_size', ''));
    select * into r from public.sourcing_strict_box_cm(nullif(v_raw, ''));
    cl := r.l_cm; cw := r.w_cm; ch := r.h_cm;
    if v_raw <> '' and r.l_cm is null then v_errors := v_errors || jsonb_build_array(format('Carton size: can''t read "%s" — e.g. 565*339*380mm.', v_raw)); end if;
  end if;

  -- the arithmetic (refuse impossible data, showing the sums)
  v_pvol := case when pl is not null then pl * pw * ph end;
  v_bvol := case when bl is not null then bl * bw * bh end;
  v_cvol := case when cl is not null then cl * cw * ch end;
  if v_gross is not null and v_qty is not null and v_net is not null then
    if v_gross < v_qty::bigint * v_net then
      v_errors := v_errors || jsonb_build_array(format(
        'Carton gross weight %s g is less than %s units × %s g net = %s g. Each unit would weigh %s g gross, less than its %s g net weight.',
        v_gross, v_qty, v_net, v_qty::bigint * v_net, round(v_gross::numeric / v_qty, 1), v_net));
    elsif v_gross > v_qty::bigint * v_net * 1.4 then
      v_warn := v_warn || jsonb_build_array(format(
        'Carton gross weight %s g is %s%% more than %s units × %s g net = %s g. That usually means the units per carton is wrong.',
        v_gross, round((v_gross::numeric / (v_qty::bigint * v_net) - 1) * 100), v_qty, v_net, v_qty::bigint * v_net));
    end if;
  end if;
  if v_cvol is not null and v_qty is not null and v_pvol is not null and v_cvol < v_qty * v_pvol then
    v_errors := v_errors || jsonb_build_array(format(
      'Carton volume %s × %s × %s cm = %s cm³ is less than %s units × product %s × %s × %s cm (%s cm³ each) = %s cm³.',
      cl, cw, ch, round(v_cvol), v_qty, pl, pw, ph, round(v_pvol), round(v_qty * v_pvol)));
  end if;
  if v_bvol is not null and v_pvol is not null and v_bvol < v_pvol then
    v_errors := v_errors || jsonb_build_array(format(
      'Retail box %s × %s × %s cm = %s cm³ is smaller than the product %s × %s × %s cm = %s cm³.',
      bl, bw, bh, round(v_bvol), pl, pw, ph, round(v_pvol)));
  end if;

  v_items := public.im_linked_items(im.id);
  select coalesce(jsonb_agg(jsonb_build_object('id', dp.id, 'model_no', dp.model_no, 'title', dp.title, 'status', dp.status) order by dp.model_no), '[]'::jsonb)
    into v_products
    from public.dropship_products dp
   where exists (select 1 from public.dropship_variants dv where dv.product_id = dp.id and dv.item_id = any(v_items));

  return jsonb_build_object(
    'ok', jsonb_array_length(v_errors) = 0,
    'errors', v_errors, 'warnings', v_warn,
    'values', jsonb_build_object('net_weight_g', v_net, 'gross_weight_g', v_gross, 'qty_per_carton', v_qty, 'moq', v_moq, 'hs_code', v_hs,
                                 'origin_country', v_oc, 'product_cm', case when pl is not null then jsonb_build_array(pl, pw, ph) end,
                                 'retail_box_cm', case when bl is not null then jsonb_build_array(bl, bw, bh) end,
                                 'carton_cm', case when cl is not null then jsonb_build_array(cl, cw, ch) end),
    'affected_products', v_products);
end $$;
revoke all on function public.im_shipping_check(uuid, jsonb) from public, anon;
grant execute on function public.im_shipping_check(uuid, jsonb) to authenticated, service_role;

-- ───────── 6. save ─────────
create or replace function public.im_save_shipping(p_item uuid, p_input jsonb, p_reason text, p_accept_warnings boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  chk jsonb;
  v jsonb;
  im public.item_master;
  p public.products;
  v_items uuid[];
  v_reason text := btrim(coalesce(p_reason, ''));
  v_affected integer;
  v_changes jsonb := '[]'::jsonb;
  v_claims text;
  f record;
  dp record;
  rt record;
  est jsonb;
  v_billed integer;
  v_routes integer := 0;
  v_mm text;
  fmt_box text;
begin
  perform public.im_guard();
  if length(v_reason) < 5 then raise exception 'REASON_REQUIRED: say why the figures are being corrected (e.g. "supplier re-measured the carton")'; end if;
  chk := public.im_shipping_check(p_item, p_input);
  if not (chk ->> 'ok')::boolean then
    return jsonb_build_object('ok', false, 'errors', chk -> 'errors', 'warnings', chk -> 'warnings');
  end if;
  if jsonb_array_length(chk -> 'warnings') > 0 and not coalesce(p_accept_warnings, false) then
    return jsonb_build_object('ok', false, 'needs_confirmation', true, 'errors', '[]'::jsonb, 'warnings', chk -> 'warnings');
  end if;
  v := chk -> 'values';
  select * into im from public.item_master where id = p_item for update;
  select * into p from public.products where item_id = im.id limit 1;
  v_items := public.im_linked_items(im.id);
  v_affected := jsonb_array_length(chk -> 'affected_products');

  -- what changes (old → new), for the audit
  for f in
    select * from (values
      ('net_weight_g', im.weight_g::text, v ->> 'net_weight_g', p_input ->> 'net_weight', p_input ? 'net_weight'),
      ('gross_weight_g', im.carton_gross_g::text, v ->> 'gross_weight_g', p_input ->> 'gross_weight', p_input ? 'gross_weight'),
      ('qty_per_carton', im.qty_per_carton::text, v ->> 'qty_per_carton', p_input ->> 'qty_per_carton', p_input ? 'qty_per_carton'),
      ('moq', p.moq::text, v ->> 'moq', p_input ->> 'moq', p_input ? 'moq'),
      ('hs_code', im.hs_code, v ->> 'hs_code', p_input ->> 'hs_code', p_input ? 'hs_code'),
      ('origin_country', im.origin_country::text, v ->> 'origin_country', p_input ->> 'origin_country', p_input ? 'origin_country'),
      ('product_size_cm', case when im.product_l_cm is not null then concat_ws(' × ', im.product_l_cm, im.product_w_cm, im.product_h_cm) end,
         case when v -> 'product_cm' <> 'null'::jsonb then concat_ws(' × ', v -> 'product_cm' ->> 0, v -> 'product_cm' ->> 1, v -> 'product_cm' ->> 2) end,
         p_input ->> 'product_size', p_input ? 'product_size'),
      ('retail_box_cm', case when im.box_l_cm is not null then concat_ws(' × ', im.box_l_cm, im.box_w_cm, im.box_h_cm) end,
         case when v -> 'retail_box_cm' <> 'null'::jsonb then concat_ws(' × ', v -> 'retail_box_cm' ->> 0, v -> 'retail_box_cm' ->> 1, v -> 'retail_box_cm' ->> 2) end,
         p_input ->> 'retail_box', p_input ? 'retail_box'),
      ('carton_size_cm', case when im.carton_l_cm is not null then concat_ws(' × ', im.carton_l_cm, im.carton_w_cm, im.carton_h_cm) end,
         case when v -> 'carton_cm' <> 'null'::jsonb then concat_ws(' × ', v -> 'carton_cm' ->> 0, v -> 'carton_cm' ->> 1, v -> 'carton_cm' ->> 2) end,
         p_input ->> 'carton_size', p_input ? 'carton_size')
    ) as t(field, old_v, new_v, raw, given)
    where given and old_v is distinct from new_v
  loop
    insert into public.item_master_changes (item_id, product_id, field, old_value, new_value, raw_input, reason, affected_products, changed_by)
    values (im.id, p.id, f.field, f.old_v, f.new_v, f.raw, v_reason, v_affected, auth.uid());
    v_changes := v_changes || jsonb_build_array(jsonb_build_object('field', f.field, 'old', f.old_v, 'new', f.new_v));
  end loop;
  if jsonb_array_length(v_changes) = 0 then
    return jsonb_build_object('ok', true, 'unchanged', true, 'changes', '[]'::jsonb, 'affected', v_affected);
  end if;

  -- the Sourcing item and every dropship item linked to it get the same figures (system step: clear caller claims around the
  -- cross-division writes, then restore them — the pattern of migration 291)
  v_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '', true);
  begin
    update public.item_master t
       set weight_g = (v ->> 'net_weight_g')::int,
           carton_gross_g = (v ->> 'gross_weight_g')::int,
           qty_per_carton = (v ->> 'qty_per_carton')::int,
           hs_code = v ->> 'hs_code',
           origin_country = (v ->> 'origin_country')::char(2),
           product_l_cm = (v -> 'product_cm' ->> 0)::numeric, product_w_cm = (v -> 'product_cm' ->> 1)::numeric, product_h_cm = (v -> 'product_cm' ->> 2)::numeric,
           box_l_cm = (v -> 'retail_box_cm' ->> 0)::numeric, box_w_cm = (v -> 'retail_box_cm' ->> 1)::numeric, box_h_cm = (v -> 'retail_box_cm' ->> 2)::numeric,
           carton_l_cm = (v -> 'carton_cm' ->> 0)::numeric, carton_w_cm = (v -> 'carton_cm' ->> 1)::numeric, carton_h_cm = (v -> 'carton_cm' ->> 2)::numeric,
           updated_at = now()
     where t.id = any(v_items);

    -- the Sourcing record shows the corrected figures in normalised text (the supplier's original stays in the audit trail)
    if p.id is not null then
      update public.products
         set net_weight = case when p_input ? 'net_weight' then (v ->> 'net_weight_g') || 'g' else net_weight end,
             gross_weight = case when p_input ? 'gross_weight' then case when v ->> 'gross_weight_g' is null then null else (v ->> 'gross_weight_g') || 'g' end else gross_weight end,
             qty_per_carton = case when p_input ? 'qty_per_carton' then case when v ->> 'qty_per_carton' is null then null else (v ->> 'qty_per_carton') || 'pcs/CTN' end else qty_per_carton end,
             product_size_mm = case when p_input ? 'product_size' then case when v -> 'product_cm' = 'null'::jsonb then null
                                 else concat_ws('*', ((v -> 'product_cm' ->> 0)::numeric * 10)::numeric(10,1)::text, ((v -> 'product_cm' ->> 1)::numeric * 10)::numeric(10,1)::text, ((v -> 'product_cm' ->> 2)::numeric * 10)::numeric(10,1)::text) || 'mm' end else product_size_mm end,
             colour_box_mm = case when p_input ? 'retail_box' then case when v -> 'retail_box_cm' = 'null'::jsonb then null
                                 else concat_ws('*', ((v -> 'retail_box_cm' ->> 0)::numeric * 10)::numeric(10,1)::text, ((v -> 'retail_box_cm' ->> 1)::numeric * 10)::numeric(10,1)::text, ((v -> 'retail_box_cm' ->> 2)::numeric * 10)::numeric(10,1)::text) || 'mm' end else colour_box_mm end,
             carton_size_mm = case when p_input ? 'carton_size' then case when v -> 'carton_cm' = 'null'::jsonb then null
                                 else concat_ws('*', ((v -> 'carton_cm' ->> 0)::numeric * 10)::numeric(10,1)::text, ((v -> 'carton_cm' ->> 1)::numeric * 10)::numeric(10,1)::text, ((v -> 'carton_cm' ->> 2)::numeric * 10)::numeric(10,1)::text) || 'mm' end else carton_size_mm end,
             origin_country = case when p_input ? 'origin_country' then v ->> 'origin_country' else origin_country end,
             moq = case when p_input ? 'moq' then (v ->> 'moq')::int else moq end,
             updated_at = now()
       where id = p.id;
    end if;

    -- recompute billed weight and the cached shipping / duty estimates of every affected dropship route; the landed price
    -- the merchant pays is NOT changed here (staff decide) — active listings are flagged "needs review" by the existing trigger
    for dp in select d.* from public.dropship_products d
               where exists (select 1 from public.dropship_variants dv where dv.product_id = d.id and dv.item_id = any(v_items)) loop
      v_billed := public.calc_billed_weight_g((select dv.item_id from public.dropship_variants dv where dv.product_id = dp.id order by dv.sort, dv.id limit 1), 5000, 100);
      update public.dropship_products d set weight_g = coalesce((select im2.weight_g from public.item_master im2 join public.dropship_variants dv on dv.item_id = im2.id
                                                                   where dv.product_id = d.id order by dv.sort, dv.id limit 1), d.weight_g),
                                            dimensions_cm = coalesce((select jsonb_build_object('l', im2.box_l_cm, 'w', im2.box_w_cm, 'h', im2.box_h_cm) from public.item_master im2
                                                                       join public.dropship_variants dv on dv.item_id = im2.id where dv.product_id = d.id and im2.box_l_cm is not null
                                                                      order by dv.sort, dv.id limit 1), d.dimensions_cm),
                                            origin_country = coalesce((v ->> 'origin_country'), d.origin_country), updated_at = now()
       where d.id = dp.id;
      if v_billed is not null then
        for rt in select * from public.dropship_routes where product_id = dp.id loop
          begin
            est := public.dropship_rate_estimate(v_billed, coalesce(dp.unit_cost_cents, 0), rt.destination_country, rt.shipping_method);
          exception when others then est := null;
          end;
          if est is not null and est ->> 'est_shipping_cents' is not null then
            update public.dropship_routes
               set est_shipping_cents = (est ->> 'est_shipping_cents')::bigint,
                   est_duties_cents = case when rt.incoterm = 'DAP' then 0 else coalesce((est ->> 'est_duties_cents')::bigint, est_duties_cents) end,
                   updated_at = now()
             where id = rt.id;
            v_routes := v_routes + 1;
          end if;
        end loop;
      end if;
      -- the owner of the product hears that a source figure changed
      if dp.created_by is not null then
        perform public.staff_notify(dp.created_by, null, 'item_master_changed', format('Source figures changed: %s', coalesce(dp.model_no, dp.title)),
          format('%s. Reason: %s', (select string_agg(x ->> 'field' || ' ' || coalesce(x ->> 'old', '—') || ' → ' || coalesce(x ->> 'new', '—'), '; ') from jsonb_array_elements(v_changes) x), v_reason),
          '/office/dropship/' || dp.id, 'dropship_product', dp.id::text, 'im-chg:' || dp.id || ':' || extract(epoch from now())::bigint);
      else
        perform public.staff_notify(null, 'admin', 'item_master_changed', format('Source figures changed: %s', coalesce(dp.model_no, dp.title)),
          format('Reason: %s', v_reason), '/office/dropship/' || dp.id, 'dropship_product', dp.id::text, 'im-chg:' || dp.id || ':' || extract(epoch from now())::bigint);
      end if;
    end loop;
  exception when others then
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    raise;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform write_audit('item_master.corrected', 'item_master', im.id::text,
    jsonb_build_object('changes', v_changes, 'reason', v_reason, 'affected_products', v_affected, 'routes_recomputed', v_routes));
  return jsonb_build_object('ok', true, 'changes', v_changes, 'affected', v_affected, 'routes_recomputed', v_routes);
end $$;
revoke all on function public.im_save_shipping(uuid, jsonb, text, boolean) from public, anon;
grant execute on function public.im_save_shipping(uuid, jsonb, text, boolean) to authenticated, service_role;

-- the edit screen's read: the Sourcing product's own figures (some products columns are hidden from signed-in users)
create or replace function public.im_item_for_product(p_product uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  p public.products;
  im public.item_master;
begin
  perform public.im_guard();
  select * into p from public.products where id = p_product;
  if p.id is null or p.item_id is null then return null; end if;
  select * into im from public.item_master where id = p.item_id;
  return jsonb_build_object(
    'product_id', p.id, 'item_id', p.item_id, 'sku', p.sku, 'title', p.title, 'moq', p.moq,
    'supplier_text', jsonb_build_object('net_weight', p.net_weight, 'product_size', p.product_size_mm, 'retail_box', p.colour_box_mm,
                                        'carton_size', p.carton_size_mm, 'qty_per_carton', p.qty_per_carton, 'gross_weight', p.gross_weight),
    'item', jsonb_build_object('weight_g', im.weight_g, 'box', case when im.box_l_cm is not null then jsonb_build_array(im.box_l_cm, im.box_w_cm, im.box_h_cm) end,
                               'product', case when im.product_l_cm is not null then jsonb_build_array(im.product_l_cm, im.product_w_cm, im.product_h_cm) end,
                               'carton', case when im.carton_l_cm is not null then jsonb_build_array(im.carton_l_cm, im.carton_w_cm, im.carton_h_cm) end,
                               'qty_per_carton', im.qty_per_carton, 'carton_gross_g', im.carton_gross_g, 'origin_country', im.origin_country, 'hs_code', im.hs_code));
end $$;
revoke all on function public.im_item_for_product(uuid) from public, anon;
grant execute on function public.im_item_for_product(uuid) to authenticated, service_role;
