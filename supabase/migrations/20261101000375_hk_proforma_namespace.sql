-- PF numbers are unique across issuers even though counters are per entity.
-- No issuer or banking setting is changed by this migration.
-- 12 Dec 2026: this change was applied by hand to live and to staging (outside the migration runner), so on both
-- databases next_document_number already carries the body below and the original one-hash guard could never pass.
-- The guard now accepts two known-good states and nothing else:
--   eed2884f… the migration-206 body this migration expects to replace (a fresh database)
--   9831374f… the body this migration itself produces (already applied out of band → re-applying is a no-op)
-- Any other body is still real drift and still stops the release.
do $guard$
declare
  v_md5 text := (select md5(pg_get_functiondef(oid)) from pg_proc
                 where proname='next_document_number' and pronamespace='public'::regnamespace);
begin
  if v_md5 = '9831374fc15526bb5ac248b22a756ff1' then
    raise notice 'next_document_number already carries this change; CREATE OR REPLACE below is a no-op.';
  elsif v_md5 is distinct from 'eed2884f0bc43d6f94dfd714489341a6' then
    raise exception 'Check document numbering function for drift';
  end if;
end;
$guard$;

CREATE OR REPLACE FUNCTION public.next_document_number(p_kind text, p_division uuid DEFAULT NULL::uuid, p_at timestamp with time zone DEFAULT now(), p_entity uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_series text;
  v_year int := extract(year from (p_at at time zone 'Asia/Shanghai'))::int;
  v_code text;
  v_n bigint;
  v_entity uuid := coalesce(p_entity, current_legal_entity_id(p_at));
begin
  v_series := case p_kind when 'invoice' then 'OCT' when 'credit_note' then 'CN' when 'proforma' then 'PF' end;
  if v_series is null then raise exception 'DOCUMENT_KIND_UNKNOWN: %', p_kind; end if;
  if v_series in ('OCT', 'CN') then
    select code into v_code from divisions where id = p_division;
    if v_code is null then raise exception 'DOCUMENT_NEEDS_DIVISION: an invoice or credit note must belong to a division'; end if;
  end if;
  insert into document_counters as c (entity_id, series, year, last_value)
  values (v_entity, v_series, v_year, 1)
  on conflict (entity_id, series, year) do update
    set last_value = c.last_value + 1, updated_at = now()
  returning c.last_value into v_n;
  if v_series = 'PF' and exists (
    select 1 from public.legal_entities where id=v_entity and code='HK-SANFORD'
  ) then
    return format('PF-HK-%s-%s', v_year, lpad(v_n::text, greatest(6,length(v_n::text)), '0'));
  end if;
  return case v_series
    when 'PF' then format('PF-%s-%s', v_year, lpad(v_n::text, 6, '0'))
    else format('%s-%s-%s-%s', v_series, v_code, v_year, lpad(v_n::text, 6, '0'))
  end;
end $function$;
