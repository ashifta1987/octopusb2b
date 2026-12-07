-- 336 · Pricing v2 (PV2-Fix):
--   1. Fix _pricing_apply_payload effective_timezone validation to read p_payload instead of $1 (p_table text).
--   2. Allow FK ON DELETE SET NULL on pricing_calculations (guard_pricing_calculations) while keeping all
--      other updates and all deletes strictly blocked.
--   3. Allow FK ON DELETE SET NULL on revenue_leakage_findings (guard_revenue_leakage_findings_immutable)
--      while keeping all other updates (outside audited dismissal) and all deletes strictly blocked.
--
-- Reversible: docs/pricing-v2/wip/20261101000336_pv2_fixes.down.sql
-- Rule 5: zero existing RLS policies modified.
-- Migration-278: explicit REVOKE/GRANT preserved on every replaced function.

-- ───────────────────────── 1. Fix _pricing_apply_payload effective_timezone check ─────────────────────────
create or replace function public._pricing_apply_payload(
  p_table text,
  p_id uuid,
  p_payload jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_protected text[] := array[
    'id','scope_key','version','status','published',
    'superseded_at','supersedes_version_id','rollback_of_version_id','note','reject_reason',
    'proposed_by','submitted_by','submitted_at','approved_by','approved_at',
    'approval_kind','override_reason','published_by','published_at','created_at','updated_at'
  ];
  v_key text;
  v_udt text;
  v_sql_type text;
  v_sets text[] := array['updated_at = now()'];
begin
  if p_payload is null or p_payload = '{}'::jsonb then
    return;
  end if;
  if jsonb_typeof(p_payload) <> 'object' then
    raise exception 'INVALID_PAYLOAD: expected JSON object';
  end if;

  for v_key in select key from jsonb_object_keys(p_payload) as key loop
    if v_key = any(v_protected) then
      raise exception 'FORBIDDEN_FIELD: governance column % cannot be set in payload', v_key;
    end if;

    select c.udt_name into v_udt
      from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_tbl
       and c.column_name = v_key;

    if v_udt is null then
      raise exception 'INVALID_FIELD: column %.% does not exist', v_tbl, v_key;
    end if;

    if jsonb_typeof(p_payload -> v_key) = 'null' then
      if v_key = 'effective_timezone' then
        v_sets := array_append(v_sets, 'effective_timezone = ''UTC''');
      else
        v_sets := array_append(v_sets, format('%I = null', v_key));
      end if;
      continue;
    end if;

    v_sql_type := case v_udt
      when 'int2' then 'smallint'
      when 'int4' then 'integer'
      when 'int8' then 'bigint'
      when 'numeric' then 'numeric'
      when 'bool' then 'boolean'
      when 'text' then 'text'
      when 'bpchar' then 'text'
      when 'uuid' then 'uuid'
      when 'timestamptz' then 'timestamptz'
      when 'date' then 'date'
      when 'pricing_rate_status' then 'public.pricing_rate_status'
      when 'jsonb' then 'jsonb'
      when '_text' then '_text'
      when '_uuid' then '_uuid'
      else null
    end;

    if v_sql_type is null then
      raise exception 'UNSUPPORTED_FIELD_TYPE: column %.% (%)', v_tbl, v_key, v_udt;
    end if;

    if v_sql_type = 'jsonb' then
      v_sets := array_append(v_sets, format('%I = ($1 -> %L)', v_key, v_key));
    elsif v_sql_type = '_text' then
      v_sets := array_append(
        v_sets,
        format('%I = coalesce((select array_agg(x) from jsonb_array_elements_text($1 -> %L) x), ''{}''::text[])', v_key, v_key)
      );
    elsif v_sql_type = '_uuid' then
      v_sets := array_append(
        v_sets,
        format('%I = coalesce((select array_agg(x::uuid) from jsonb_array_elements_text($1 -> %L) x), ''{}''::uuid[])', v_key, v_key)
      );
    elsif v_sql_type = 'timestamptz' then
      v_sets := array_append(
        v_sets,
        format('%I = ($1 ->> %L)::timestamptz', v_key, v_key)
      );
    else
      if v_key = 'effective_timezone' then
        if not exists (select 1 from pg_timezone_names where name = (p_payload ->> 'effective_timezone')) then
          raise exception 'INVALID_TIMEZONE: unknown timezone %', (p_payload ->> 'effective_timezone');
        end if;
      end if;
      v_sets := array_append(
        v_sets,
        format('%I = ($1 ->> %L)::%s', v_key, v_key, v_sql_type)
      );
    end if;
  end loop;

  execute format('update public.%I set %s where id = $2', v_tbl, array_to_string(v_sets, ', '))
    using p_payload, p_id;
end $$;

revoke all on function public._pricing_apply_payload(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public._pricing_apply_payload(text, uuid, jsonb) to service_role;

-- ───────────────────────── 2. Allow FK ON DELETE SET NULL on pricing_calculations ─────────────────────────
create or replace function public.guard_pricing_calculations()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
     and old.org_id is not null
     and new.org_id is null
     and (to_jsonb(new) - 'org_id') is not distinct from (to_jsonb(old) - 'org_id')
     and not exists (select 1 from public.organizations o where o.id = old.org_id) then
    return new;
  end if;
  raise exception 'PRICING_CALCULATION_IMMUTABLE: pricing_calculations rows cannot be updated or deleted';
end $$;

revoke all on function public.guard_pricing_calculations() from public, anon, authenticated;
grant execute on function public.guard_pricing_calculations() to service_role;

-- ───────────────────────── 3. Allow FK ON DELETE SET NULL on revenue_leakage_findings ─────────────────────────
create or replace function public.guard_revenue_leakage_findings_immutable()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'REVENUE_LEAKAGE_FINDINGS_NO_DELETE: leakage findings can only be dismissed with a reason, never deleted';
  end if;
  if tg_op = 'UPDATE'
     and old.org_id is not null
     and new.org_id is null
     and (to_jsonb(new) - 'org_id') is not distinct from (to_jsonb(old) - 'org_id')
     and not exists (select 1 from public.organizations o where o.id = old.org_id) then
    return new;
  end if;
  if coalesce(current_setting('octopus.allow_leakage_dismiss', true), '') <> 'true' then
    raise exception 'REVENUE_LEAKAGE_IMMUTABLE: use dismiss_revenue_leakage_finding() to dismiss findings';
  end if;
  if (new.id is distinct from old.id)
     or (new.run_id is distinct from old.run_id)
     or (new.finding_key is distinct from old.finding_key)
     or (new.kind is distinct from old.kind)
     or (new.severity is distinct from old.severity)
     or (new.department is distinct from old.department)
     or (new.org_id is distinct from old.org_id)
     or (new.ref_type is distinct from old.ref_type)
     or (new.ref_id is distinct from old.ref_id)
     or (new.evidence_refs is distinct from old.evidence_refs)
     or (new.exclusions_checked is distinct from old.exclusions_checked)
     or (new.summary is distinct from old.summary)
     or (new.occurred_at is distinct from old.occurred_at)
     or (new.created_at is distinct from old.created_at) then
    raise exception 'REVENUE_LEAKAGE_IMMUTABLE: finding evidence fields cannot be modified';
  end if;
  return new;
end $$;

revoke all on function public.guard_revenue_leakage_findings_immutable() from public, anon, authenticated;
grant execute on function public.guard_revenue_leakage_findings_immutable() to service_role;
