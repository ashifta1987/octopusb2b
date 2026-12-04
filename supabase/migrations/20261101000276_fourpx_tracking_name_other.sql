-- Integration fix 6 (owner, 1 Dec 2026): white-label tracking name for 4PX on Shopify.
-- carrier_tracking_names (carrier='4px', platform='shopify') has company_name NULL with use_branded_link = true;
-- the equivalent YunExpress row reads 'Other'. Set the 4PX row to the same Octopus-safe generic value so no future
-- sender can show "4PX" to a buyer. Only touches the row while it is still NULL (a value staff set later is kept).
-- Then make the database enforce it (owner review): company_name defaults to 'Other' and can no longer be NULL.
-- c0_tracking_name_save turned a blank field into NULL; it now saves 'Other' instead, so a staff member clearing
-- the field gets the safe generic name rather than a raw NOT NULL error. Only that one line of the function changes
-- (body otherwise identical to migration 250; create or replace keeps its existing grants).
-- Down: supabase/migrations/down/20261101000276_fourpx_tracking_name_other.down.sql

update public.carrier_tracking_names
   set company_name = 'Other'
 where carrier = '4px'
   and platform = 'shopify'
   and company_name is null;

alter table public.carrier_tracking_names alter column company_name set default 'Other';
alter table public.carrier_tracking_names alter column company_name set not null;

create or replace function public.c0_tracking_name_save(p_carrier text, p_platform text, p_company text, p_url_template text, p_use_branded_link boolean, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before public.carrier_tracking_names;
  v_after public.carrier_tracking_names;
  v_company text := coalesce(nullif(btrim(coalesce(p_company, '')), ''), 'Other');  -- 276: blank means the generic 'Other' (column is NOT NULL)
  v_url text := nullif(btrim(coalesce(p_url_template, '')), '');
begin
  if auth.uid() is null or not is_staff() or distributor_restricted() or not (is_admin() or dropship_can_edit(division_id_of('DS'))) then
    raise exception 'FORBIDDEN: Dropship editors and admins change tracking company names.';
  end if;
  if p_carrier is null or p_carrier not in ('yunexpress', '4px') then raise exception 'INVALID_INPUT: Unknown carrier.'; end if;
  if p_platform is null or not (p_platform = any (public.c0_platforms('store')) or p_platform = 'csv') then raise exception 'INVALID_INPUT: Unknown store platform.'; end if;
  if v_company is not null and (length(v_company) > 80 or v_company ~ '[<>{}]') then raise exception 'INVALID_INPUT: The company name must be 1 to 80 characters.'; end if;
  if v_url is not null and (length(v_url) > 300 or v_url !~ '^https://[^\s<>"]+$' or position('{tracking}' in v_url) = 0) then
    raise exception 'INVALID_INPUT: The tracking link must start with https:// and contain {tracking}.';
  end if;
  select * into v_before from public.carrier_tracking_names where carrier = p_carrier and platform = p_platform;
  insert into public.carrier_tracking_names (carrier, platform, company_name, use_branded_link, url_template, note, updated_by, updated_at)
  values (p_carrier, p_platform, v_company, coalesce(p_use_branded_link, true), v_url, left(nullif(btrim(coalesce(p_note, '')), ''), 300), auth.uid(), now())
  on conflict (carrier, platform) do update set company_name = excluded.company_name, use_branded_link = excluded.use_branded_link,
    url_template = excluded.url_template, note = excluded.note, updated_by = excluded.updated_by, updated_at = now()
  returning * into v_after;
  perform write_audit('c0.tracking_name_saved', 'carrier_tracking_names', p_carrier || ':' || p_platform,
    jsonb_build_object('before', case when v_before.carrier is null then null else jsonb_build_object('company_name', v_before.company_name, 'url_template', v_before.url_template, 'use_branded_link', v_before.use_branded_link) end,
                       'after', jsonb_build_object('company_name', v_after.company_name, 'url_template', v_after.url_template, 'use_branded_link', v_after.use_branded_link)));
  return jsonb_build_object('carrier', v_after.carrier, 'platform', v_after.platform, 'company_name', v_after.company_name,
                            'use_branded_link', v_after.use_branded_link, 'url_template', v_after.url_template);
end $$;
