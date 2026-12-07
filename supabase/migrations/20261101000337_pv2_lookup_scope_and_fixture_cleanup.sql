-- 337 · Pricing v2 (PV2-Fix2):
--   1. Scope & effective-window lookup fixes across engine, legacy-wiring, leakage, profitability, and trial helpers
--      (so plan/country/warehouse/division-scoped or out-of-window rows never leak across scopes).
--   2. Governance support to retire/end-date active versions cleanly (guard_pricing_governed_version +
--      pricing_retire_version + pricing_cancel_batch_draft + pricing_batch_drafts 'cancelled' status) without deleting history.
--   3. One-time service_role cleanup RPC pricing_close_test_fixture_rows() (strictly restricted to scope_key LIKE 'e2e-pv2-%')
--      invoked once to close existing staging E2E fixture rows without deleting history, with audit_log entry.
--
-- Reversible: supabase/migrations/down/20261101000337_pv2_lookup_scope_and_fixture_cleanup.down.sql
-- Rule 5: zero existing RLS policies modified.
-- Migration-278 & 321: explicit REVOKE/GRANT preserved on every function.

-- ───────────────────────── 1. Internal Org Active-Plan Helper (service_role only) ─────────────────────────
create or replace function public._pricing_org_active_plan(p_org_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select nullif(lower(btrim(coalesce(s.plan_code, ''))), '')
    from public.subscriptions s
   where p_org_id is not null
     and s.org_id = p_org_id
     and s.status in ('active', 'trialing', 'grace')
   order by s.updated_at desc
   limit 1;
$$;

revoke all on function public._pricing_org_active_plan(uuid) from public, anon, authenticated;
grant execute on function public._pricing_org_active_plan(uuid) to service_role;

-- ───────────────────────── 2. Batch Draft Cancelled Status + Governed Retire/Cleanup RPCs ─────────────────────────
alter table public.pricing_batch_drafts drop constraint if exists pricing_batch_drafts_status_check;
alter table public.pricing_batch_drafts add constraint pricing_batch_drafts_status_check
  check (status in ('draft', 'rejected', 'cancelled'));

create or replace function public.pricing_retire_version(
  p_table text,
  p_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_reason text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Retired active version');
  v_cur jsonb;
  v_after jsonb;
begin
  if not public.pricing_can('approve') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();

  execute format('select to_jsonb(r) from public.%I r where id = $1 for update', v_tbl)
    into v_cur using p_id;
  if v_cur is null then
    raise exception 'NOT_FOUND';
  end if;
  if (v_cur ->> 'status') <> 'active' then
    raise exception 'PRICING_BAD_STATUS: only active versions can be retired (got %)', v_cur ->> 'status';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      $q$
        update public.%I
           set status = 'superseded',
               superseded_at = coalesce(superseded_at, now()),
               effective_to = case
                 when effective_from is not null and effective_from >= now() then clock_timestamp()
                 else least(coalesce(effective_to, now()), now())
               end,
               published = false,
               published_by = null,
               published_at = null,
               reject_reason = coalesce(reject_reason, $1),
               updated_at = now()
         where id = $2
         returning to_jsonb(%I)
      $q$,
      v_tbl, v_tbl
    ) into v_after using v_reason, p_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  if coalesce((v_cur ->> 'published')::boolean, false) then
    perform public._pricing_log_version_event(
      v_tbl, p_id, v_after ->> 'scope_key', (v_after ->> 'version')::integer,
      'unpublished', 'active', 'active', v_uid, v_after ->> 'approval_kind',
      v_reason, null, null, null
    );
  end if;

  perform public._pricing_log_version_event(
    v_tbl, p_id, v_after ->> 'scope_key', (v_after ->> 'version')::integer,
    'superseded', 'active', 'superseded', v_uid, v_after ->> 'approval_kind',
    v_reason, (v_after ->> 'effective_to')::timestamptz, v_after ->> 'effective_timezone', v_after
  );
  perform public.write_audit(
    'pricing_version.retired', v_tbl, p_id::text,
    jsonb_build_object(
      'version', (v_after ->> 'version')::integer,
      'scope_key', v_after ->> 'scope_key',
      'effective_to', v_after ->> 'effective_to',
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'id', p_id,
    'table', v_tbl,
    'version', (v_after ->> 'version')::integer,
    'status', 'superseded',
    'published', false,
    'effective_to', v_after ->> 'effective_to'
  );
end $$;

revoke all on function public.pricing_retire_version(text, uuid, text) from public, anon;
grant execute on function public.pricing_retire_version(text, uuid, text) to authenticated, service_role;

create or replace function public.pricing_cancel_batch_draft(
  p_batch_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_batch public.pricing_batch_drafts;
  v_reason text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Cancelled batch draft');
  v_cid uuid;
  v_st text;
begin
  if not public.pricing_can('approve') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();

  select * into v_batch from public.pricing_batch_drafts where id = p_batch_id for update;
  if v_batch.id is null then
    raise exception 'NOT_FOUND';
  end if;

  if v_batch.status <> 'cancelled' then
    update public.pricing_batch_drafts
       set status = 'cancelled',
           note = coalesce(nullif(btrim(coalesce(p_reason, '')), ''), note)
     where id = p_batch_id;

    if to_regclass(format('public.%I', v_batch.target_table)) is not null
       and cardinality(v_batch.created_version_ids) > 0 then
      foreach v_cid in array v_batch.created_version_ids loop
        execute format('select status::text from public.%I where id = $1', v_batch.target_table)
          into v_st using v_cid;
        if v_st in ('draft', 'submitted', 'approved', 'scheduled') then
          perform public.pricing_cancel_version(v_batch.target_table, v_cid, v_reason);
        end if;
      end loop;
    end if;

    perform public.write_audit(
      'pricing_batch.cancelled',
      'pricing_batch_drafts',
      p_batch_id::text,
      jsonb_build_object('target_table', v_batch.target_table, 'row_count', v_batch.row_count)
    );
  end if;

  return jsonb_build_object('id', p_batch_id, 'status', 'cancelled');
end $$;

revoke all on function public.pricing_cancel_batch_draft(uuid, text) from public, anon;
grant execute on function public.pricing_cancel_batch_draft(uuid, text) to authenticated, service_role;

create or replace function public.pricing_close_test_fixture_rows()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jwt_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role');
  v_tbl text;
  v_rec record;
  v_closed_active integer := 0;
  v_cancelled_pending integer := 0;
  v_cancelled_batches integer := 0;
  v_tbl_active integer;
  v_tbl_pending integer;
  v_summary jsonb := '{}'::jsonb;
  v_batch record;
  v_is_e2e boolean;
begin
  if v_jwt_role <> 'service_role' or current_user in ('anon', 'authenticated') then
    raise exception 'FORBIDDEN: pricing_close_test_fixture_rows is service_role only';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    for v_tbl in
      select gt.table_name
        from public.pricing_governed_tables gt
       order by gt.table_name
    loop
      if to_regclass(format('public.%I', v_tbl)) is null then
        continue;
      end if;

      v_tbl_active := 0;
      v_tbl_pending := 0;

      for v_rec in execute format(
        $q$
          select id, scope_key, version, published, approval_kind, effective_timezone
            from public.%I
           where scope_key like 'e2e-pv2-%%'
             and status = 'active'
           for update
        $q$,
        v_tbl
      ) loop
        execute format(
          $q$
            update public.%I
               set status = 'superseded',
                   superseded_at = coalesce(superseded_at, now()),
                   effective_to = case
                     when effective_from is not null and effective_from >= now() then clock_timestamp()
                     else least(coalesce(effective_to, now()), now())
                   end,
                   published = false,
                   published_by = null,
                   published_at = null,
                   reject_reason = coalesce(reject_reason, 'Closed e2e-pv2 test fixture'),
                   updated_at = now()
             where id = $1
          $q$,
          v_tbl
        ) using v_rec.id;

        if coalesce(v_rec.published, false) then
          perform public._pricing_log_version_event(
            v_tbl, v_rec.id, v_rec.scope_key, v_rec.version,
            'unpublished', 'active', 'active', null, v_rec.approval_kind,
            'Closed e2e-pv2 test fixture', null, v_rec.effective_timezone, null
          );
        end if;
        perform public._pricing_log_version_event(
          v_tbl, v_rec.id, v_rec.scope_key, v_rec.version,
          'superseded', 'active', 'superseded', null, v_rec.approval_kind,
          'Closed e2e-pv2 test fixture', now(), v_rec.effective_timezone, null
        );

        v_tbl_active := v_tbl_active + 1;
        v_closed_active := v_closed_active + 1;
      end loop;

      for v_rec in execute format(
        $q$
          select id, scope_key, version, status
            from public.%I
           where scope_key like 'e2e-pv2-%%'
             and status in ('draft', 'submitted', 'approved', 'scheduled')
           for update
        $q$,
        v_tbl
      ) loop
        execute format(
          $q$
            update public.%I
               set status = 'cancelled',
                   published = false,
                   published_by = null,
                   published_at = null,
                   reject_reason = coalesce(reject_reason, 'Cancelled e2e-pv2 test fixture'),
                   updated_at = now()
             where id = $1
          $q$,
          v_tbl
        ) using v_rec.id;

        perform public._pricing_log_version_event(
          v_tbl, v_rec.id, v_rec.scope_key, v_rec.version,
          'cancelled', v_rec.status, 'cancelled', null, null,
          'Cancelled e2e-pv2 test fixture', null, null, null
        );

        v_tbl_pending := v_tbl_pending + 1;
        v_cancelled_pending := v_cancelled_pending + 1;
      end loop;

      if v_tbl_active > 0 or v_tbl_pending > 0 then
        v_summary := v_summary || jsonb_build_object(
          v_tbl,
          jsonb_build_object('closed_active', v_tbl_active, 'cancelled_pending', v_tbl_pending)
        );
      end if;
    end loop;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  for v_batch in
    select b.id, b.target_table, b.created_version_ids, b.note
      from public.pricing_batch_drafts b
     where b.status <> 'cancelled'
     for update
  loop
    v_is_e2e := (coalesce(v_batch.note, '') like '%e2e-pv2-%');
    if not v_is_e2e
       and cardinality(v_batch.created_version_ids) > 0
       and exists (select 1 from public.pricing_governed_tables gt where gt.table_name = v_batch.target_table)
       and to_regclass(format('public.%I', v_batch.target_table)) is not null then
      execute format(
        'select exists (select 1 from public.%I t where t.id = any($1) and t.scope_key like ''e2e-pv2-%%'')',
        v_batch.target_table
      ) into v_is_e2e using v_batch.created_version_ids;
    end if;

    if v_is_e2e then
      update public.pricing_batch_drafts
         set status = 'cancelled',
             note = coalesce(note, 'Cancelled e2e-pv2 test fixture batch draft')
       where id = v_batch.id;
      v_cancelled_batches := v_cancelled_batches + 1;
    end if;
  end loop;

  perform public.write_audit(
    'pricing.test_fixtures_closed',
    'pricing_governed_tables',
    'e2e-pv2-%',
    jsonb_build_object(
      'closed_active', v_closed_active,
      'cancelled_pending', v_cancelled_pending,
      'cancelled_batch_drafts', v_cancelled_batches,
      'tables', v_summary
    )
  );

  return jsonb_build_object(
    'ok', true,
    'closed_active', v_closed_active,
    'cancelled_pending', v_cancelled_pending,
    'cancelled_batch_drafts', v_cancelled_batches,
    'tables', v_summary
  );
end $$;

revoke all on function public.pricing_close_test_fixture_rows() from public, anon, authenticated;
grant execute on function public.pricing_close_test_fixture_rows() to service_role;

-- ───────────────────────── 3. Updated Trigger & Scoped Lookups ─────────────────────────
CREATE OR REPLACE FUNCTION public.guard_pricing_governed_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_old jsonb;
  v_new jsonb;
  v_meta text[] := array[
    'status','published','published_by','published_at','effective_from','effective_timezone',
    'superseded_at','supersedes_version_id','submitted_by','submitted_at','approved_by','approved_at',
    'approval_kind','override_reason','reject_reason','updated_at'
  ];
  v_old_vals jsonb;
  v_new_vals jsonb;
begin
  if tg_op = 'DELETE' then
    raise exception 'PRICING_VERSION_IMMUTABLE: version rows cannot be deleted';
  end if;

  if coalesce(current_setting('octopus.allow_pricing_version_transition', true), '') <> 'true' then
    raise exception 'PRICING_VERSION_IMMUTABLE: use pricing_* governance RPCs to modify or transition versions';
  end if;

  v_old := to_jsonb(old);
  v_new := to_jsonb(new);

  if (v_new ->> 'version') is distinct from (v_old ->> 'version')
     or (v_new ->> 'scope_key') is distinct from (v_old ->> 'scope_key')
     or (v_new ->> 'proposed_by') is distinct from (v_old ->> 'proposed_by')
     or (v_new ->> 'rollback_of_version_id') is distinct from (v_old ->> 'rollback_of_version_id')
     or ((v_old ->> 'supersedes_version_id') is not null and (v_new ->> 'supersedes_version_id') is distinct from (v_old ->> 'supersedes_version_id')) then
    raise exception 'PRICING_VERSION_IMMUTABLE: version number, scope_key, proposer, and lineage cannot be altered';
  end if;

  v_old_vals := v_old - v_meta - array['note'];
  v_new_vals := v_new - v_meta - array['note'];

  if old.status = 'draft' then
    if new.status not in ('draft', 'submitted', 'withdrawn', 'cancelled') then
      raise exception 'PRICING_BAD_TRANSITION: draft can only transition to draft, submitted, withdrawn, or cancelled (got %)', new.status;
    end if;
    if new.status <> 'draft' and v_new_vals is distinct from v_old_vals then
      raise exception 'PRICING_VERSION_IMMUTABLE: commercial values cannot change during status transition';
    end if;
  elsif old.status = 'submitted' then
    if v_new_vals is distinct from v_old_vals then
      raise exception 'PRICING_VERSION_IMMUTABLE: submitted version values are locked';
    end if;
    if new.status not in ('approved', 'scheduled', 'active', 'rejected', 'withdrawn', 'cancelled') then
      raise exception 'PRICING_BAD_TRANSITION: submitted cannot transition to %', new.status;
    end if;
  elsif old.status = 'approved' then
    if v_new_vals is distinct from v_old_vals then
      raise exception 'PRICING_VERSION_IMMUTABLE: approved version values are locked';
    end if;
    if new.status not in ('approved', 'scheduled', 'active', 'cancelled') then
      raise exception 'PRICING_BAD_TRANSITION: approved cannot transition to %', new.status;
    end if;
  elsif old.status = 'scheduled' then
    if v_new_vals is distinct from v_old_vals then
      raise exception 'PRICING_VERSION_IMMUTABLE: scheduled version values are locked';
    end if;
    if new.status not in ('scheduled', 'active', 'cancelled') then
      raise exception 'PRICING_BAD_TRANSITION: scheduled cannot transition to %', new.status;
    end if;
  elsif old.status = 'active' then
    if new.status = 'active' then
      if v_new_vals is distinct from v_old_vals then
        raise exception 'PRICING_VERSION_IMMUTABLE: active version values are locked';
      end if;
      -- Only publication flag toggle via pricing_publish_version is allowed while remaining active
      if (v_new - array['published','published_by','published_at','updated_at'])
         is distinct from (v_old - array['published','published_by','published_at','updated_at']) then
        raise exception 'PRICING_ACTIVE_LOCKED: active version cannot alter approval or effective fields';
      end if;
    elsif new.status = 'superseded' then
      if (v_new_vals - array['effective_to']) is distinct from (v_old_vals - array['effective_to']) then
        raise exception 'PRICING_VERSION_IMMUTABLE: active version values are locked';
      end if;
      if (v_new ->> 'approved_by') is distinct from (v_old ->> 'approved_by')
         or (v_new ->> 'effective_from') is distinct from (v_old ->> 'effective_from')
         or (v_new ->> 'approval_kind') is distinct from (v_old ->> 'approval_kind')
         or (v_new ->> 'override_reason') is distinct from (v_old ->> 'override_reason') then
        raise exception 'PRICING_ACTIVE_LOCKED: active->superseded cannot alter approval metadata';
      end if;
    else
      raise exception 'PRICING_ACTIVE_LOCKED: active version can only transition to superseded (got %)', new.status;
    end if;
  else
    raise exception 'PRICING_VERSION_TERMINAL: % version is terminal and immutable', old.status;
  end if;

  return new;
end $function$;

revoke all on function public.guard_pricing_governed_version() from public, anon, authenticated;
grant execute on function public.guard_pricing_governed_version() to service_role;

CREATE OR REPLACE FUNCTION public._pricing_evaluate_charge_event(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_service_code text := nullif(btrim(coalesce(p_request ->> 'service_code', '')), '');
  v_division_code text := nullif(upper(btrim(coalesce(p_request ->> 'division_code', ''))), '');
  v_plan_code text := coalesce(nullif(lower(btrim(coalesce(p_request ->> 'plan_code', ''))), ''), public._pricing_org_active_plan(nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid));
  v_rfq_tier text := nullif(lower(btrim(coalesce(p_request ->> 'rfq_tier', ''))), '');
  v_loc_tier text := nullif(lower(btrim(coalesce(p_request ->> 'location_tier', ''))), '');
  v_cert_scope text := nullif(lower(btrim(coalesce(p_request ->> 'certificate_scope', ''))), '');
  v_media_scope text := nullif(lower(btrim(coalesce(p_request ->> 'media_scope', ''))), '');
  v_wh_code text := nullif(upper(btrim(coalesce(p_request ->> 'warehouse_code', ''))), '');
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_product_id uuid := nullif(btrim(coalesce(p_request ->> 'product_id', '')), '')::uuid;
  v_currency text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);
  v_qty numeric(24,8) := coalesce((p_request ->> 'qty')::numeric, 1)::numeric(24,8);
  v_base_input_minor bigint := (p_request ->> 'base_minor')::bigint;
  v_partner_cost_minor bigint := (p_request ->> 'partner_cost_minor')::bigint;
  v_cost_minor bigint := (p_request ->> 'cost_minor')::bigint;
  v_promo_code text := p_request ->> 'promo_code';
  v_promo_codes text[] := (
    select array_agg(x) from jsonb_array_elements_text(
      case when jsonb_typeof(p_request -> 'promo_codes') = 'array' then p_request -> 'promo_codes' else '[]'::jsonb end
    ) x
  );

  v_contract public.customer_contract_rates;
  v_svc public.service_rate_versions;
  v_comm public.commercial_rule_versions;
  v_win_table text := null;
  v_win_id uuid := null;
  v_win_scope_level integer := null;
  v_rate_status public.pricing_rate_status := 'UNSET';
  v_unit text := 'unset';
  v_amount_minor bigint := null;
  v_rate_bp integer := null;
  v_line_min bigint := null;
  v_line_max bigint := null;
  v_min_margin_bp integer := null;

  v_contract_disc_bp integer := null;
  v_mem_disc_bp integer := null;
  v_allowance_covered boolean := false;
  v_allowance_reason text := null;

  v_base_minor bigint := null;
  v_surcharge_minor bigint := 0;
  v_discount_res jsonb;
  v_discount_minor bigint := 0;
  v_bound_res jsonb;
  v_final_minor bigint := null;

  v_requires_quote boolean := false;
  v_blocked_reasons text[] := '{}';
  v_lines jsonb := '[]'::jsonb;
  v_internal_lines jsonb := '[]'::jsonb;
  v_inclusions jsonb := '[]'::jsonb;
  v_exclusions jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_formula text := '';
  v_rate_refs jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
begin
  perform public.pricing_currency_exponent(v_currency);

  -- Check allowance-first stop (org_service_allowances / INCLUDED)
  if v_org_id is not null and v_service_code is not null then
    if exists (
      select 1 from public.org_service_allowances a
       where a.org_id = v_org_id
         and a.service_code = v_service_code
         and a.allowance_limit is not null
         and a.used_count < a.allowance_limit
         and (a.allowance_period_end is null or a.allowance_period_end > v_as_of)
    ) then
      v_allowance_covered := true;
      v_allowance_reason := 'org_service_allowance';
    end if;
  end if;

  -- Precedence Level 1: customer_contract_rates
  v_contract := public._pricing_resolve_contract_rate(
    v_org_id, v_service_code, v_plan_code, v_wh_code, v_country, v_product_id, v_division_code, v_as_of, v_sim_sched
  );

  if v_contract.id is not null then
    v_contract_disc_bp := v_contract.discount_bp;
    v_min_margin_bp := coalesce(v_contract.min_margin_bp, v_min_margin_bp);
    if v_contract.rate_status in ('UNSET', 'DISABLED', 'INCLUDED', 'QUOTE_REQUIRED')
       or v_contract.amount_minor is not null
       or (v_contract.rate_status = 'PERCENTAGE' and v_contract.rate_bp is not null) then
      v_win_table := 'customer_contract_rates';
      v_win_id := v_contract.id;
      v_win_scope_level := 1;
      v_rate_status := v_contract.rate_status;
      v_unit := v_contract.unit;
      v_amount_minor := v_contract.amount_minor;
      v_rate_bp := v_contract.rate_bp;
      v_line_min := v_contract.min_amount_minor;
      v_line_max := v_contract.max_amount_minor;
      v_rate_ids := array_append(v_rate_ids, v_contract.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'customer_contract_rates', 'id', v_contract.id, 'version', v_contract.version, 'scope_level', 1));
    end if;
  end if;

  -- Precedence Levels 2 -> 3 -> 4: service_rate_versions (if no Level 1 winning base)
  if v_win_id is null and v_service_code is not null then
    select s.* into v_svc
      from public.service_rate_versions s
     where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, v_as_of, v_sim_sched)
       and s.service_code = v_service_code
       and s.currency = v_currency
       and (s.plan_code is null or s.plan_code = v_plan_code)
       and (s.warehouse_code is null or s.warehouse_code = v_wh_code)
       and (s.country is null or s.country = v_country)
       and (s.division_code is null or s.division_code = v_division_code)
       and (s.rfq_tier is null or s.rfq_tier = v_rfq_tier)
       and (s.location_tier is null or s.location_tier = v_loc_tier)
       and (s.certificate_scope is null or s.certificate_scope = v_cert_scope)
       and (s.media_scope is null or s.media_scope = v_media_scope)
     order by
       case
         when s.plan_code is not null and (s.warehouse_code is not null or s.country is not null) then 2
         when s.warehouse_code is not null or s.country is not null then 3
         else 4
       end asc,
       ((s.plan_code is not null)::int + (s.warehouse_code is not null)::int + (s.country is not null)::int + (s.division_code is not null)::int) desc,
       s.effective_from desc nulls last,
       s.version desc,
       s.id desc
     limit 1;

    if v_svc.id is not null then
      v_win_table := 'service_rate_versions';
      v_win_id := v_svc.id;
      v_win_scope_level := case
        when v_svc.plan_code is not null and (v_svc.warehouse_code is not null or v_svc.country is not null) then 2
        when v_svc.warehouse_code is not null or v_svc.country is not null then 3
        else 4
      end;
      v_rate_status := v_svc.rate_status;
      v_unit := v_svc.unit;
      v_amount_minor := coalesce(v_svc.amount_minor, v_svc.per_manday_minor, v_svc.per_sku_minor, v_svc.per_asset_minor, v_svc.package_minor);
      v_rate_bp := v_svc.rate_bp;
      v_line_min := v_svc.min_amount_minor;
      v_line_max := v_svc.max_amount_minor;
      v_rate_ids := array_append(v_rate_ids, v_svc.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'service_rate_versions', 'id', v_svc.id, 'version', v_svc.version, 'scope_level', v_win_scope_level));
    end if;
  end if;

  -- Precedence Level 5: commercial_rule_versions fallback (for platform rules like commission/markup/min_margin)
  select cr.* into v_comm
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_currency
   order by (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc, cr.id desc
   limit 1;

  if v_comm.id is not null then
    v_min_margin_bp := coalesce(v_min_margin_bp, v_comm.sourcing_min_margin_bp, v_comm.ds_min_margin_bp);
    if v_win_id is null then
      v_win_table := 'commercial_rule_versions';
      v_win_id := v_comm.id;
      v_win_scope_level := 5;
      v_rate_status := v_comm.rate_status;
      v_unit := v_comm.unit;
      v_rate_ids := array_append(v_rate_ids, v_comm.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'commercial_rule_versions', 'id', v_comm.id, 'version', v_comm.version, 'scope_level', 5));
    end if;
  end if;

  -- Membership discount check (if org has active plan or plan_code given)
  if v_plan_code is not null then
    select spv.rate_bp into v_mem_disc_bp
      from public.subscription_plan_versions spv
     where public._pricing_is_row_effective(spv.status, spv.approved_by, spv.effective_from, spv.effective_to, v_as_of, v_sim_sched)
       and spv.plan_code = v_plan_code
       and (spv.country is null or spv.country = v_country)
       and spv.rate_status = 'PERCENTAGE'
       and spv.rate_bp is not null
     order by spv.effective_from desc nulls last, spv.version desc
     limit 1;
  end if;

  -- Step 1: Allowance-first stop
  if v_allowance_covered or v_rate_status = 'INCLUDED' then
    v_base_minor := 0;
    v_final_minor := 0;
    v_formula := coalesce(v_allowance_reason, 'INCLUDED');
    v_inclusions := jsonb_build_array(jsonb_build_object('code', coalesce(v_service_code, 'event'), 'reason', v_formula));
    v_lines := jsonb_build_array(jsonb_build_object(
      'code', coalesce(v_service_code, 'charge_event'),
      'label', coalesce(v_service_code, 'Charge event'),
      'rate_status', case when v_rate_status = 'INCLUDED' then 'INCLUDED' else 'FIXED' end,
      'display_state', case when v_rate_status = 'INCLUDED' then 'INCLUDED' else 'FREE' end,
      'rate_table', v_win_table,
      'rate_version_id', v_win_id,
      'scope_level', v_win_scope_level,
      'formula', v_formula,
      'base_minor', 0,
      'qty', v_qty,
      'unit', v_unit,
      'unit_rate_minor', 0,
      'rate_bp', null,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'due_now_minor', 0,
      'due_later_minor', 0,
      'amount_minor', 0
    ));
    return jsonb_build_object(
      'ok', true,
      'currency', v_currency,
      'rate_version_ids', v_rate_ids,
      'rate_version_refs', v_rate_refs,
      'commercial_rule_version_id', v_comm.id,
      'lines', v_lines,
      'inclusions', v_inclusions,
      'exclusions', v_exclusions,
      'assumptions', jsonb_build_array('Allowance/INCLUDED applied first; modifiers skipped'),
      'formula_summary', v_formula,
      'subtotal_minor', 0,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'total_due_now_minor', 0,
      'total_due_later_minor', 0,
      'total_minor', 0,
      'requires_quote', false,
      'blocked_reasons', '[]'::jsonb,
      'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Step 2: Handle rate_status fail-closed states
  if v_win_id is null or v_rate_status in ('UNSET', 'QUOTE_REQUIRED') then
    v_requires_quote := true;
    v_formula := 'QUOTE_REQUIRED';
    v_lines := jsonb_build_array(jsonb_build_object(
      'code', coalesce(v_service_code, 'charge_event'),
      'label', coalesce(v_service_code, 'Charge event'),
      'rate_status', v_rate_status,
      'display_state', 'QUOTE_REQUIRED',
      'rate_table', v_win_table,
      'rate_version_id', v_win_id,
      'scope_level', v_win_scope_level,
      'formula', 'UNSET -> QUOTE_REQUIRED',
      'base_minor', null,
      'qty', v_qty,
      'unit', v_unit,
      'unit_rate_minor', null,
      'rate_bp', null,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'due_now_minor', null,
      'due_later_minor', null,
      'amount_minor', null
    ));
    return jsonb_build_object(
      'ok', false,
      'route', 'QUOTE_REQUIRED',
      'currency', v_currency,
      'rate_version_ids', v_rate_ids,
      'rate_version_refs', v_rate_refs,
      'commercial_rule_version_id', v_comm.id,
      'lines', v_lines,
      'inclusions', v_inclusions,
      'exclusions', v_exclusions,
      'assumptions', jsonb_build_array('Rate unset; routed to QUOTE_REQUIRED (never coerced to 0)'),
      'formula_summary', v_formula,
      'subtotal_minor', null,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'total_due_now_minor', null,
      'total_due_later_minor', null,
      'total_minor', null,
      'requires_quote', true,
      'blocked_reasons', jsonb_build_array('QUOTE_REQUIRED'),
      'staff_only_details', '{}'::jsonb
    );
  end if;

  if v_rate_status = 'DISABLED' then
    v_blocked_reasons := array['RATE_DISABLED'];
    v_lines := jsonb_build_array(jsonb_build_object(
      'code', coalesce(v_service_code, 'charge_event'),
      'label', coalesce(v_service_code, 'Charge event'),
      'rate_status', 'DISABLED',
      'display_state', 'DISABLED',
      'rate_table', v_win_table,
      'rate_version_id', v_win_id,
      'scope_level', v_win_scope_level,
      'formula', 'DISABLED',
      'base_minor', null,
      'qty', v_qty,
      'unit', v_unit,
      'unit_rate_minor', null,
      'rate_bp', null,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'due_now_minor', null,
      'due_later_minor', null,
      'amount_minor', null
    ));
    return jsonb_build_object(
      'ok', false,
      'currency', v_currency,
      'rate_version_ids', v_rate_ids,
      'rate_version_refs', v_rate_refs,
      'commercial_rule_version_id', v_comm.id,
      'lines', v_lines,
      'inclusions', v_inclusions,
      'exclusions', jsonb_build_array(jsonb_build_object('code', coalesce(v_service_code, 'charge_event'), 'reason', 'RATE_DISABLED')),
      'assumptions', jsonb_build_array('Rate explicitly disabled at winning scope; stops fallback'),
      'formula_summary', 'RATE_DISABLED',
      'subtotal_minor', null,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'total_due_now_minor', null,
      'total_due_later_minor', null,
      'total_minor', null,
      'requires_quote', false,
      'blocked_reasons', to_jsonb(v_blocked_reasons),
      'staff_only_details', '{}'::jsonb
    );
  end if;

  if v_rate_status = 'INTERNAL_COST' then
    v_base_minor := coalesce(v_amount_minor, case when v_base_input_minor is not null and v_rate_bp is not null then public.pricing_apply_bp(v_base_input_minor, v_rate_bp, v_currency) else 0 end);
    v_internal_lines := jsonb_build_array(jsonb_build_object(
      'code', coalesce(v_service_code, 'internal_cost'),
      'label', coalesce(v_service_code, 'Internal cost'),
      'rate_status', 'INTERNAL_COST',
      'rate_table', v_win_table,
      'rate_version_id', v_win_id,
      'cost_minor', v_base_minor,
      'rate_bp', v_rate_bp,
      'amount_minor', v_base_minor
    ));
    return jsonb_build_object(
      'ok', true,
      'currency', v_currency,
      'rate_version_ids', v_rate_ids,
      'rate_version_refs', v_rate_refs,
      'commercial_rule_version_id', v_comm.id,
      'lines', '[]'::jsonb,
      'inclusions', v_inclusions,
      'exclusions', v_exclusions,
      'assumptions', jsonb_build_array('INTERNAL_COST isolated from customer projection'),
      'formula_summary', 'INTERNAL_COST',
      'subtotal_minor', 0,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'total_due_now_minor', 0,
      'total_due_later_minor', 0,
      'total_minor', 0,
      'requires_quote', false,
      'blocked_reasons', '[]'::jsonb,
      'staff_only_calc', true,
      'staff_only_details', case when p_can_see_costs then jsonb_build_object('internal_lines', v_internal_lines, 'internal_cost_minor', v_base_minor) else '{}'::jsonb end
    );
  end if;

  if v_rate_status = 'PASS_THROUGH' then
    if v_partner_cost_minor is null or v_partner_cost_minor < 0 then
      v_requires_quote := true;
      return jsonb_build_object(
        'ok', false,
        'route', 'QUOTE_REQUIRED',
        'currency', v_currency,
        'rate_version_ids', v_rate_ids,
        'rate_version_refs', v_rate_refs,
        'lines', jsonb_build_array(jsonb_build_object(
          'code', coalesce(v_service_code, 'pass_through'),
          'rate_status', 'PASS_THROUGH',
          'display_state', 'QUOTE_REQUIRED',
          'formula', 'PASS_THROUGH missing partner_cost_minor -> QUOTE_REQUIRED',
          'amount_minor', null
        )),
        'inclusions', v_inclusions,
        'exclusions', v_exclusions,
        'assumptions', jsonb_build_array('PASS_THROUGH requires verified partner quote'),
        'formula_summary', 'PARTNER_QUOTE_MISSING',
        'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', true,
        'blocked_reasons', jsonb_build_array('PARTNER_QUOTE_MISSING'),
        'staff_only_details', '{}'::jsonb
      );
    end if;
    v_base_minor := v_partner_cost_minor + coalesce(public.pricing_apply_bp(v_partner_cost_minor, v_rate_bp, v_currency), 0);
    v_formula := format('partner_cost(%s) * (1 + %s/10000)', v_partner_cost_minor, coalesce(v_rate_bp, 0));
  elsif v_rate_status = 'TIERED' then
    if v_win_table = 'service_rate_versions' then
      select t.amount_minor, t.rate_bp into v_amount_minor, v_rate_bp
        from public.service_rate_tiers t
       where t.rate_version_id = v_win_id
         and v_qty >= t.min_qty
         and (t.max_qty is null or v_qty <= t.max_qty)
       order by t.min_qty desc
       limit 1;
    end if;
    if v_amount_minor is null and v_rate_bp is null then
      v_requires_quote := true;
      return jsonb_build_object(
        'ok', false, 'route', 'QUOTE_REQUIRED', 'currency', v_currency,
        'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
        'lines', '[]'::jsonb, 'inclusions', v_inclusions, 'exclusions', v_exclusions,
        'assumptions', jsonb_build_array('No matching tier bracket; routed to QUOTE_REQUIRED'),
        'formula_summary', 'TIER_OUT_OF_RANGE',
        'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', true, 'blocked_reasons', jsonb_build_array('QUOTE_REQUIRED'),
        'staff_only_details', '{}'::jsonb
      );
    end if;
    if v_amount_minor is not null then
      v_base_minor := public.pricing_round_half_up((v_amount_minor::numeric(24,8) * v_qty), v_currency);
      v_formula := format('tier_unit(%s) * qty(%s)', v_amount_minor, v_qty);
    else
      v_base_minor := public.pricing_apply_bp(coalesce(v_base_input_minor, 0), v_rate_bp, v_currency);
      v_formula := format('tier_bp(%s) of %s', v_rate_bp, coalesce(v_base_input_minor, 0));
    end if;
  elsif v_rate_status = 'PERCENTAGE' then
    if v_base_input_minor is null then
      v_requires_quote := true;
      return jsonb_build_object(
        'ok', false, 'route', 'QUOTE_REQUIRED', 'currency', v_currency,
        'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
        'lines', '[]'::jsonb, 'inclusions', v_inclusions, 'exclusions', v_exclusions,
        'assumptions', jsonb_build_array('PERCENTAGE rate requires base_minor'),
        'formula_summary', 'BASE_UNKNOWN',
        'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', true, 'blocked_reasons', jsonb_build_array('QUOTE_REQUIRED'),
        'staff_only_details', '{}'::jsonb
      );
    end if;
    v_base_minor := public.pricing_apply_bp(v_base_input_minor, v_rate_bp, v_currency);
    v_formula := format('round_half_up(%s * %s / 10000)', v_base_input_minor, v_rate_bp);
  elsif v_rate_status = 'USAGE' then
    v_base_minor := public.pricing_round_half_up((v_amount_minor::numeric(24,8) * v_qty), v_currency);
    v_formula := case when v_amount_minor = 0 then 'FREE' else format('round_half_up(%s * %s)', v_qty, v_amount_minor) end;
  else
    -- FIXED
    v_base_minor := v_amount_minor;
    v_formula := case when v_amount_minor = 0 then 'FREE' else format('fixed(%s)', v_amount_minor) end;
  end if;

  -- Step 4: Discounts (skipped if base = 0 FREE)
  if coalesce(v_base_minor, 0) > 0 then
    v_discount_res := public._pricing_apply_discounts(
      v_base_minor, v_org_id, v_service_code, v_division_code, v_plan_code, v_country,
      v_promo_code, v_currency, v_as_of, v_sim_sched,
      v_contract_disc_bp, v_mem_disc_bp, v_cost_minor, v_min_margin_bp, v_promo_codes
    );
    v_discount_minor := (v_discount_res ->> 'discount_minor')::bigint;
  else
    v_discount_res := jsonb_build_object('discount_minor', 0, 'applied_discounts', '[]'::jsonb, 'floor_clamped', false);
    v_discount_minor := 0;
  end if;

  -- Step 5: Min/Max bounds & final half-up line total
  v_final_minor := greatest(0::bigint, v_base_minor + v_surcharge_minor - v_discount_minor);
  v_bound_res := public._pricing_apply_bounds(
    v_final_minor, 'line', v_org_id, v_division_code, v_service_code, v_wh_code, v_plan_code, v_country,
    v_currency, v_as_of, v_sim_sched, v_line_min, v_line_max
  );
  v_final_minor := (v_bound_res ->> 'amount_minor')::bigint;

  v_lines := jsonb_build_array(jsonb_build_object(
    'code', coalesce(v_service_code, 'charge_event'),
    'label', coalesce(v_service_code, 'Charge event'),
    'rate_status', v_rate_status,
    'display_state', public.pricing_classify(v_final_minor, v_rate_status),
    'rate_table', v_win_table,
    'rate_version_id', v_win_id,
    'scope_level', v_win_scope_level,
    'formula', v_formula,
    'base_minor', v_base_minor,
    'qty', v_qty,
    'unit', v_unit,
    'unit_rate_minor', v_amount_minor,
    'rate_bp', v_rate_bp,
    'discount_minor', v_discount_minor,
    'surcharge_minor', v_surcharge_minor,
    'tax_minor', 0,
    'due_now_minor', v_final_minor,
    'due_later_minor', 0,
    'amount_minor', v_final_minor
  ));

  return jsonb_build_object(
    'ok', true,
    'currency', v_currency,
    'rate_version_ids', v_rate_ids,
    'rate_version_refs', v_rate_refs,
    'commercial_rule_version_id', v_comm.id,
    'lines', v_lines,
    'inclusions', v_inclusions,
    'exclusions', v_exclusions,
    'assumptions', jsonb_build_array(format('Winning scope level %s (%s)', v_win_scope_level, v_win_table)),
    'applied_discounts', coalesce(v_discount_res -> 'applied_discounts', '[]'::jsonb),
    'bounds_applied', v_bound_res,
    'formula_summary', v_formula,
    'subtotal_minor', v_base_minor,
    'discount_minor', v_discount_minor,
    'surcharge_minor', v_surcharge_minor,
    'tax_minor', 0,
    'total_due_now_minor', v_final_minor,
    'total_due_later_minor', 0,
    'total_minor', v_final_minor,
    'requires_quote', false,
    'blocked_reasons', '[]'::jsonb,
    'staff_only_details', case
      when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
        'cost_minor', v_cost_minor,
        'partner_cost_minor', v_partner_cost_minor,
        'min_margin_bp', v_min_margin_bp,
        'floor_clamped', coalesce((v_discount_res ->> 'floor_clamped')::boolean, false)
      ))
      else '{}'::jsonb
    end
  );
end $function$;

revoke all on function public._pricing_evaluate_charge_event(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_evaluate_charge_event(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_a_membership(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_scope text := lower(btrim(coalesce(nullif(p_request ->> 'service_scope', ''), 'all')));
  v_interval text := lower(btrim(coalesce(nullif(p_request ->> 'billing_interval', ''), 'monthly')));
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_current_plan text := nullif(lower(btrim(coalesce(p_request ->> 'current_plan_code', ''))), '');
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);
  v_usage jsonb := coalesce(p_request -> 'actual_usage', p_request -> 'usage', '{}'::jsonb);

  v_seats integer := greatest(0, coalesce((v_usage ->> 'seats')::integer, 0));
  v_stores integer := greatest(0, coalesce((v_usage ->> 'stores')::integer, 0));
  v_live_prods integer := greatest(0, coalesce((v_usage ->> 'live_products')::integer, 0));
  v_imports integer := greatest(0, coalesce((v_usage ->> 'imports_month')::integer, 0));
  v_orders integer := greatest(0, coalesce((v_usage ->> 'orders_month')::integer, 0));
  v_ai integer := greatest(0, coalesce((v_usage ->> 'ai_usage')::integer, 0));
  v_rfqs integer := greatest(0, coalesce((v_usage ->> 'rfqs_month')::integer, 0));

  v_has_typed boolean := false;
  v_rec record;
  v_ov public.subscription_overrides;
  v_plans jsonb := '[]'::jsonb;
  v_eligible boolean;
  v_reasons text[];
  v_base bigint;
  v_overage bigint;
  v_total bigint;
  v_disc_res jsonb;
  v_disc bigint;
  v_rec_code text := null;
  v_rec_total bigint := null;
  v_rec_name text := null;
  v_cur_eligible boolean := null;
  v_cur_total bigint := null;
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_assumptions jsonb := jsonb_build_array(
    format('Comparison interval=%s, currency=%s', v_interval, v_cur),
    'Plans exceeding a cap without an overage rate are ineligible; existing plan is never silently upgraded'
  );
  v_req_quote boolean := false;
  v_eff_seats integer;
  v_eff_stores integer;
  v_eff_imports integer;
  v_eff_ai integer;
  v_eff_rfq integer;
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_org_id is not null and v_current_plan is null then
    select s.plan_code into v_current_plan
      from public.subscriptions s
     where s.org_id = v_org_id and s.status in ('active','trialing','grace')
     order by s.updated_at desc
     limit 1;
  end if;

  select exists (
    select 1 from public.subscription_plan_versions spv
    join public.subscription_plans sp on sp.code = spv.plan_code
     where sp.active = true
       and public._pricing_is_row_effective(spv.status, spv.approved_by, spv.effective_from, spv.effective_to, v_as_of, v_sim_sched)
       and (v_scope = 'all' or coalesce(spv.service_scope, sp.service_scope) in (v_scope, 'all'))
       and (spv.billing_interval is null or spv.billing_interval = v_interval)
       and spv.currency = v_cur
       and (spv.country is null or spv.country = v_country)
  ) into v_has_typed;

  if v_has_typed then
    for v_rec in
      select sp.code, sp.name, sp.sort_order, sp.service_scope as catalog_scope, spv.*
        from public.subscription_plans sp
        join public.subscription_plan_versions spv on spv.plan_code = sp.code
       where sp.active = true
         and public._pricing_is_row_effective(spv.status, spv.approved_by, spv.effective_from, spv.effective_to, v_as_of, v_sim_sched)
         and (v_scope = 'all' or coalesce(spv.service_scope, sp.service_scope) in (v_scope, 'all'))
         and (spv.billing_interval is null or spv.billing_interval = v_interval)
         and spv.currency = v_cur
         and (spv.country is null or spv.country = v_country)
       order by sp.sort_order asc, sp.code asc, spv.effective_from desc nulls last, spv.version desc
    loop
      v_eligible := true;
      v_reasons := '{}';
      v_overage := 0;

      v_ov := null;
      if v_org_id is not null then
        select * into v_ov
          from public.subscription_overrides o
         where o.org_id = v_org_id
           and (o.plan_code is null or o.plan_code = v_rec.code)
           and o.status = 'active'
           and (o.effective_from is null or o.effective_from <= v_as_of)
           and (o.effective_to is null or o.effective_to > v_as_of)
         order by (o.plan_code is not null) desc, o.created_at desc
         limit 1;
      end if;

      v_eff_seats := coalesce(v_ov.seats_limit, v_rec.seats_limit);
      v_eff_stores := coalesce(v_ov.stores_limit, v_rec.stores_limit);
      v_eff_imports := coalesce(v_ov.imports_month_limit, v_rec.imports_month_limit);
      v_eff_ai := coalesce(v_ov.ai_usage_limit, v_rec.ai_usage_limit);
      v_eff_rfq := coalesce(v_ov.rfq_allowance_count, v_rec.rfq_allowance_count);

      if v_rec.rate_status = 'DISABLED' then
        v_eligible := false;
        v_reasons := array_append(v_reasons, 'PLAN_DISABLED');
      end if;

      if v_eff_seats is not null and v_seats > v_eff_seats then
        if v_rec.overage_seat_minor is not null then
          v_overage := v_overage + ((v_seats - v_eff_seats)::bigint * v_rec.overage_seat_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'SEATS_LIMIT_EXCEEDED');
        end if;
      end if;

      if v_eff_stores is not null and v_stores > v_eff_stores then
        if v_rec.overage_store_minor is not null then
          v_overage := v_overage + ((v_stores - v_eff_stores)::bigint * v_rec.overage_store_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'STORES_LIMIT_EXCEEDED');
        end if;
      end if;

      if v_rec.live_products_limit is not null and v_live_prods > v_rec.live_products_limit then
        v_eligible := false;
        v_reasons := array_append(v_reasons, 'LIVE_PRODUCTS_LIMIT_EXCEEDED');
      end if;

      if v_eff_imports is not null and v_imports > v_eff_imports then
        if v_rec.overage_import_minor is not null then
          v_overage := v_overage + ((v_imports - v_eff_imports)::bigint * v_rec.overage_import_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'IMPORTS_LIMIT_EXCEEDED');
        end if;
      end if;

      if v_rec.orders_month_limit is not null and v_orders > v_rec.orders_month_limit then
        if v_rec.overage_order_minor is not null then
          v_overage := v_overage + ((v_orders - v_rec.orders_month_limit)::bigint * v_rec.overage_order_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'ORDERS_LIMIT_EXCEEDED');
        end if;
      end if;

      if v_eff_ai is not null and v_ai > v_eff_ai then
        if v_rec.overage_ai_unit_minor is not null then
          v_overage := v_overage + ((v_ai - v_eff_ai)::bigint * v_rec.overage_ai_unit_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'AI_USAGE_LIMIT_EXCEEDED');
        end if;
      end if;

      if v_eff_rfq is not null and v_rfqs > v_eff_rfq then
        if v_rec.overage_rfq_minor is not null then
          v_overage := v_overage + ((v_rfqs - v_eff_rfq)::bigint * v_rec.overage_rfq_minor);
        else
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'RFQ_ALLOWANCE_EXCEEDED');
        end if;
      end if;

      if v_ov.custom_amount_minor is not null then
        v_base := v_ov.custom_amount_minor;
      elsif v_interval = 'annual' then
        v_base := coalesce(v_rec.annual_amount_minor, case when v_rec.amount_minor is not null then v_rec.amount_minor * 12 else null end);
      else
        v_base := v_rec.amount_minor;
      end if;

      if v_rec.rate_status in ('UNSET', 'QUOTE_REQUIRED') or v_base is null then
        v_eligible := false;
        v_reasons := array_append(v_reasons, 'QUOTE_REQUIRED');
        v_total := null;
        v_disc := 0;
        v_req_quote := true;
      else
        v_disc_res := public._pricing_apply_discounts(
          v_base + v_overage, v_org_id, 'subscription', coalesce(v_rec.service_scope, v_rec.catalog_scope), v_rec.code,
          p_request ->> 'country', p_request ->> 'promo_code', v_cur, v_as_of, v_sim_sched,
          null, null, null, null
        );
        v_disc := coalesce((v_disc_res ->> 'discount_minor')::bigint, 0);
        v_total := greatest(0::bigint, v_base + v_overage - v_disc);
      end if;

      v_rate_ids := array_append(v_rate_ids, v_rec.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'subscription_plan_versions', 'id', v_rec.id, 'plan_code', v_rec.code, 'version', v_rec.version));

      if v_current_plan = v_rec.code then
        v_cur_eligible := v_eligible;
        v_cur_total := v_total;
      end if;

      if v_eligible and v_total is not null then
        if v_rec_total is null or v_total < v_rec_total then
          v_rec_total := v_total;
          v_rec_code := v_rec.code;
          v_rec_name := v_rec.name;
        end if;
      end if;

      v_plans := v_plans || jsonb_build_array(jsonb_build_object(
        'plan_code', v_rec.code,
        'plan_name', v_rec.name,
        'service_scope', coalesce(v_rec.service_scope, v_rec.catalog_scope),
        'billing_interval', v_interval,
        'rate_status', v_rec.rate_status,
        'display_state', public.pricing_classify(v_total, v_rec.rate_status),
        'eligible', v_eligible,
        'ineligible_reasons', to_jsonb(v_reasons),
        'base_minor', v_base,
        'overage_minor', v_overage,
        'discount_minor', v_disc,
        'total_minor', v_total,
        'currency', v_cur,
        'rate_version_id', v_rec.id
      ));
    end loop;
  else
    -- Legacy fallback: dropship_plans + saas_plans (read-only mirror when typed versions empty)
    v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: dropship_plans / saas_plans (typed subscription_plan_versions empty)');
    if v_scope in ('all', 'dropship') then
      for v_rec in
        select * from public.dropship_plans where active = true and currency = v_cur order by sort_order asc, code asc
      loop
        v_eligible := true;
        v_reasons := '{}';
        if v_rec.stores_limit is not null and v_stores > v_rec.stores_limit then
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'STORES_LIMIT_EXCEEDED');
        end if;
        if v_rec.live_products_limit is not null and v_live_prods > v_rec.live_products_limit then
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'LIVE_PRODUCTS_LIMIT_EXCEEDED');
        end if;
        if v_rec.orders_month_limit is not null and v_orders > v_rec.orders_month_limit then
          v_eligible := false;
          v_reasons := array_append(v_reasons, 'ORDERS_LIMIT_EXCEEDED');
        end if;
        v_base := case when v_interval = 'annual' then v_rec.price_cents * 12 else v_rec.price_cents end;
        v_total := v_base;
        if v_current_plan = v_rec.code then v_cur_eligible := v_eligible; v_cur_total := v_total; end if;
        if v_eligible and (v_rec_total is null or v_total < v_rec_total) then
          v_rec_total := v_total; v_rec_code := v_rec.code; v_rec_name := v_rec.name;
        end if;
        v_plans := v_plans || jsonb_build_array(jsonb_build_object(
          'plan_code', v_rec.code, 'plan_name', v_rec.name, 'service_scope', 'dropship',
          'billing_interval', v_interval, 'rate_status', case when v_total = 0 then 'FIXED' else 'FIXED' end,
          'display_state', public.pricing_classify(v_total, 'FIXED'),
          'eligible', v_eligible, 'ineligible_reasons', to_jsonb(v_reasons),
          'base_minor', v_base, 'overage_minor', 0, 'discount_minor', 0, 'total_minor', v_total,
          'currency', v_cur, 'legacy_source', 'dropship_plans'
        ));
      end loop;
    end if;
    if v_scope in ('all', 'platform', 'saas') then
      for v_rec in
        select * from public.saas_plans where active = true and currency = v_cur and billing_interval = v_interval order by sort_order asc, code asc
      loop
        v_eligible := true;
        v_base := v_rec.price_cents;
        v_total := v_base;
        if v_current_plan = v_rec.code then v_cur_eligible := true; v_cur_total := v_total; end if;
        if v_rec_total is null or v_total < v_rec_total then
          v_rec_total := v_total; v_rec_code := v_rec.code; v_rec_name := v_rec.name;
        end if;
        v_plans := v_plans || jsonb_build_array(jsonb_build_object(
          'plan_code', v_rec.code, 'plan_name', v_rec.name, 'service_scope', v_rec.service,
          'billing_interval', v_rec.billing_interval, 'rate_status', 'FIXED',
          'display_state', public.pricing_classify(v_total, 'FIXED'),
          'eligible', true, 'ineligible_reasons', '[]'::jsonb,
          'base_minor', v_base, 'overage_minor', 0, 'discount_minor', 0, 'total_minor', v_total,
          'currency', v_cur, 'legacy_source', 'saas_plans'
        ));
      end loop;
    end if;
  end if;

  if v_rec_code is not null then
    v_lines := jsonb_build_array(jsonb_build_object(
      'code', 'recommended_plan:' || v_rec_code,
      'label', coalesce(v_rec_name, v_rec_code),
      'rate_status', 'FIXED',
      'display_state', public.pricing_classify(v_rec_total, 'FIXED'),
      'formula', format('lowest eligible total for %s (%s)', v_rec_code, v_interval),
      'base_minor', v_rec_total,
      'qty', 1,
      'unit', case when v_interval = 'annual' then 'per_year' else 'per_month' end,
      'unit_rate_minor', v_rec_total,
      'discount_minor', 0,
      'surcharge_minor', 0,
      'tax_minor', 0,
      'due_now_minor', v_rec_total,
      'due_later_minor', 0,
      'amount_minor', v_rec_total
    ));
  end if;

  return jsonb_build_object(
    'ok', v_rec_code is not null,
    'calc_code', 'A',
    'calculation_version', 1,
    'currency', v_cur,
    'rate_version_ids', v_rate_ids,
    'rate_version_refs', v_rate_refs,
    'plans', v_plans,
    'recommended_plan_code', v_rec_code,
    'recommended_total_minor', v_rec_total,
    'current_plan_code', v_current_plan,
    'current_plan_eligible', v_cur_eligible,
    'current_plan_total_minor', v_cur_total,
    'auto_upgraded', false,
    'requires_explicit_upgrade_consent', v_current_plan is not null and v_rec_code is not null and v_rec_code <> v_current_plan,
    'lines', v_lines,
    'inclusions', '[]'::jsonb,
    'exclusions', '[]'::jsonb,
    'assumptions', v_assumptions,
    'formula_summary', case when v_rec_code is not null then format('recommended=%s (%s)', v_rec_code, v_rec_total) else 'NO_ELIGIBLE_PLAN' end,
    'subtotal_minor', v_rec_total,
    'discount_minor', 0,
    'surcharge_minor', 0,
    'tax_minor', 0,
    'total_due_now_minor', v_rec_total,
    'total_due_later_minor', 0,
    'total_minor', v_rec_total,
    'requires_quote', v_req_quote and v_rec_code is null,
    'blocked_reasons', case when v_rec_code is null then jsonb_build_array('NO_ELIGIBLE_PLAN') else '[]'::jsonb end,
    'staff_only_details', '{}'::jsonb
  );
end $function$;

revoke all on function public._pricing_calc_a_membership(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_a_membership(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_b_rfq_sample(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_kind text := lower(btrim(coalesce(nullif(p_request ->> 'request_kind', ''), nullif(p_request ->> 'service_code', ''), 'rfq')));
  v_priority text := lower(btrim(coalesce(nullif(p_request ->> 'priority_tier', ''), 'standard')));
  v_complexity text := lower(btrim(coalesce(nullif(p_request ->> 'rfq_complexity', ''), 'standard')));
  v_line_count integer := greatest(1, coalesce((p_request ->> 'line_count')::integer, 1));
  v_qty integer := greatest(1, coalesce((p_request ->> 'qty')::integer, 1));
  v_sample_unit_minor bigint := (p_request ->> 'sample_unit_price_minor')::bigint;
  v_follow_on_minor bigint := (p_request ->> 'follow_on_order_minor')::bigint;
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_plan_code text := coalesce(nullif(lower(btrim(coalesce(p_request ->> 'plan_code', ''))), ''), public._pricing_org_active_plan(nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid));
  v_wh_code text := nullif(upper(btrim(coalesce(p_request ->> 'warehouse_code', ''))), '');
  v_div_code text := nullif(upper(btrim(coalesce(p_request ->> 'division_code', ''))), '');
  v_rfq_tier text := nullif(lower(btrim(coalesce(p_request ->> 'rfq_tier', ''))), '');
  v_loc_tier text := nullif(lower(btrim(coalesce(p_request ->> 'location_tier', ''))), '');
  v_cert_scope text := nullif(lower(btrim(coalesce(p_request ->> 'certificate_scope', ''))), '');
  v_media_scope text := nullif(lower(btrim(coalesce(p_request ->> 'media_scope', ''))), '');
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_contract public.customer_contract_rates;
  v_svc public.service_rate_versions;
  v_trial public.rfq_trial_usage;
  v_cred public.rfq_credit_balances;
  v_billing_mode text := null;
  v_base_minor bigint := null;
  v_surcharge_minor bigint := 0;
  v_goods_minor bigint := 0;
  v_sample_credit_minor bigint := 0;
  v_extra_lines integer := 0;
  v_legacy_fee bigint;
  v_disc_res jsonb;
  v_disc_minor bigint := 0;
  v_total_minor bigint := null;
  v_lines jsonb := '[]'::jsonb;
  v_inclusions jsonb := '[]'::jsonb;
  v_exclusions jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_rate_status public.pricing_rate_status := 'UNSET';
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_kind in ('rfq', 'dropship_request') then
    -- 1) Allowance-first: trial allowance -> RFQ credits (strictly mutual exclusion)
    if v_org_id is not null then
      select * into v_trial from public.rfq_trial_usage where org_id = v_org_id;
      if v_trial.org_id is not null and v_trial.allowance_granted is not null and v_trial.used_count < v_trial.allowance_granted then
        v_billing_mode := 'trial';
        v_lines := jsonb_build_array(jsonb_build_object(
          'code', v_kind, 'label', v_kind || ' (lifetime trial allowance)',
          'rate_status', 'INCLUDED', 'display_state', 'INCLUDED',
          'formula', format('trial_remaining=%s', v_trial.allowance_granted - v_trial.used_count),
          'base_minor', 0, 'qty', 1, 'unit', 'per_rfq', 'unit_rate_minor', 0,
          'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'due_now_minor', 0, 'due_later_minor', 0, 'amount_minor', 0
        ));
        return jsonb_build_object(
          'ok', true, 'calc_code', 'B', 'calculation_version', 1, 'currency', v_cur,
          'billing_mode', 'trial', 'pricing_status', 'FREE',
          'trial_remaining', v_trial.allowance_granted - v_trial.used_count,
          'credits_remaining', coalesce((select credits_remaining from public.rfq_credit_balances where org_id = v_org_id), 0),
          'rate_version_ids', '[]'::jsonb, 'rate_version_refs', '[]'::jsonb,
          'lines', v_lines, 'inclusions', jsonb_build_array(jsonb_build_object('code', 'rfq_trial', 'reason', 'lifetime_trial_allowance')),
          'exclusions', '[]'::jsonb, 'assumptions', jsonb_build_array('Trial allowance applied first; no promos stacked'),
          'formula_summary', 'TRIAL_ALLOWANCE',
          'subtotal_minor', 0, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'total_due_now_minor', 0, 'total_due_later_minor', 0, 'total_minor', 0,
          'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
        );
      end if;

      select * into v_cred from public.rfq_credit_balances where org_id = v_org_id;
      if v_cred.org_id is not null and v_cred.credits_remaining > 0 then
        v_billing_mode := 'credit';
        v_lines := jsonb_build_array(jsonb_build_object(
          'code', v_kind, 'label', v_kind || ' (1 RFQ credit)',
          'rate_status', 'INCLUDED', 'display_state', 'INCLUDED',
          'formula', format('credit_balance=%s -> debit 1', v_cred.credits_remaining),
          'base_minor', 0, 'qty', 1, 'unit', 'per_rfq', 'unit_rate_minor', 0,
          'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'due_now_minor', 0, 'due_later_minor', 0, 'amount_minor', 0
        ));
        return jsonb_build_object(
          'ok', true, 'calc_code', 'B', 'calculation_version', 1, 'currency', v_cur,
          'billing_mode', 'credit', 'pricing_status', 'FREE',
          'trial_remaining', 0,
          'credits_remaining', v_cred.credits_remaining,
          'rate_version_ids', '[]'::jsonb, 'rate_version_refs', '[]'::jsonb,
          'lines', v_lines, 'inclusions', jsonb_build_array(jsonb_build_object('code', 'rfq_credit', 'reason', 'credit_balance_consumed')),
          'exclusions', '[]'::jsonb, 'assumptions', jsonb_build_array('Credit unit applied before fee; mutually exclusive with cash fee'),
          'formula_summary', 'RFQ_CREDIT',
          'subtotal_minor', 0, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'total_due_now_minor', 0, 'total_due_later_minor', 0, 'total_minor', 0,
          'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
        );
      end if;
    end if;

    -- 2) Contract / Service Rate Versions
    v_contract := public._pricing_resolve_contract_rate(v_org_id, v_kind, v_plan_code, null, v_country, null, 'SRC', v_as_of, v_sim_sched);
    if v_contract.id is not null and (
      v_contract.rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') or v_contract.amount_minor is not null
    ) then
      v_rate_status := v_contract.rate_status;
      v_base_minor := v_contract.amount_minor;
      v_rate_ids := array_append(v_rate_ids, v_contract.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'customer_contract_rates', 'id', v_contract.id, 'version', v_contract.version));
    else
      select s.* into v_svc
        from public.service_rate_versions s
       where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, v_as_of, v_sim_sched)
         and s.service_code = v_kind
         and s.currency = v_cur
         and (s.plan_code is null or s.plan_code = v_plan_code)
         and (s.country is null or s.country = v_country)
         and (s.warehouse_code is null or s.warehouse_code = v_wh_code)
         and (
           s.division_code is null
           or s.division_code = coalesce(v_div_code, 'SRC')
           or (v_kind = 'dropship_request' and s.division_code = 'DS')
         )
         and (s.rfq_tier is null or s.rfq_tier = v_rfq_tier)
         and (s.location_tier is null or s.location_tier = v_loc_tier)
         and (s.certificate_scope is null or s.certificate_scope = v_cert_scope)
         and (s.media_scope is null or s.media_scope = v_media_scope)
       order by ((s.plan_code is not null)::int * 8 + (s.warehouse_code is not null)::int * 4 + (s.country is not null)::int * 2 + (s.division_code is not null)::int) desc, s.effective_from desc nulls last, s.version desc
       limit 1;

      if v_svc.id is not null then
        v_rate_status := v_svc.rate_status;
        v_base_minor := v_svc.amount_minor;
        v_rate_ids := array_append(v_rate_ids, v_svc.id);
        v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'service_rate_versions', 'id', v_svc.id, 'version', v_svc.version));
      else
        -- Legacy fallback: current_service_price(v_kind, v_cur)
        v_legacy_fee := public.current_service_price(v_kind, v_cur);
        v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: current_service_price');
        if v_legacy_fee is null then
          v_rate_status := 'QUOTE_REQUIRED';
          v_base_minor := null;
        elsif v_legacy_fee = 0 then
          v_rate_status := 'FIXED';
          v_base_minor := 0;
        else
          v_rate_status := 'FIXED';
          v_base_minor := v_legacy_fee;
        end if;
      end if;
    end if;

    if v_rate_status = 'DISABLED' then
      v_blocked := array['RATE_DISABLED'];
    elsif v_rate_status in ('UNSET', 'QUOTE_REQUIRED') or (v_rate_status <> 'INCLUDED' and v_rate_status <> 'TIERED' and v_base_minor is null) then
      v_requires_quote := true;
      v_billing_mode := 'quote_required';
      v_blocked := array['QUOTE_REQUIRED'];
    elsif v_rate_status = 'INCLUDED' then
      v_base_minor := 0;
      v_billing_mode := 'free';
    else
      if v_svc.id is not null and v_rate_status = 'TIERED' then
        select t.amount_minor into v_base_minor
          from public.service_rate_tiers t
         where t.rate_version_id = v_svc.id
           and v_line_count >= t.min_qty and (t.max_qty is null or v_line_count <= t.max_qty)
         order by t.min_qty desc limit 1;
        if v_base_minor is null then
          v_requires_quote := true;
          v_billing_mode := 'quote_required';
          v_blocked := array['QUOTE_REQUIRED'];
        end if;
      end if;

      if not v_requires_quote then
        -- Priority & special-line surcharges from service_rate_versions
        if v_svc.id is not null then
          if v_priority = 'priority' then
            v_surcharge_minor := v_surcharge_minor + coalesce(v_svc.priority_surcharge_minor, 0)
              + coalesce(public.pricing_apply_bp(v_base_minor, v_svc.priority_surcharge_bp, v_cur), 0);
          end if;
          if v_complexity = 'special' or (v_svc.included_lines_cap is not null and v_line_count > v_svc.included_lines_cap) then
            v_extra_lines := case
              when v_svc.included_lines_cap is not null then greatest(1, v_line_count - v_svc.included_lines_cap)
              else 1
            end;
            v_surcharge_minor := v_surcharge_minor + (v_extra_lines::bigint * coalesce(v_svc.special_line_minor, 0));
          end if;
        end if;

        if v_base_minor > 0 then
          v_disc_res := public._pricing_apply_discounts(
            v_base_minor, v_org_id, v_kind, 'SRC', v_plan_code, v_country, p_request ->> 'promo_code',
            v_cur, v_as_of, v_sim_sched, v_contract.discount_bp, null, null, null
          );
          v_disc_minor := coalesce((v_disc_res ->> 'discount_minor')::bigint, 0);
        end if;
        v_total_minor := greatest(0::bigint, v_base_minor + v_surcharge_minor - v_disc_minor);
        v_billing_mode := case when v_total_minor = 0 then 'free' else 'fee' end;
      end if;
    end if;

    v_lines := jsonb_build_array(jsonb_build_object(
      'code', v_kind,
      'label', case when v_kind = 'dropship_request' then 'Dropship product request' else 'Sourcing RFQ' end,
      'rate_status', v_rate_status,
      'display_state', case when v_requires_quote then 'QUOTE_REQUIRED' else public.pricing_classify(v_total_minor, v_rate_status) end,
      'formula', case when v_requires_quote then 'UNSET -> QUOTE_REQUIRED' when v_total_minor = 0 then 'FREE' else format('base(%s)+surcharge(%s)-disc(%s)', v_base_minor, v_surcharge_minor, v_disc_minor) end,
      'base_minor', v_base_minor,
      'qty', v_line_count,
      'unit', 'per_rfq',
      'unit_rate_minor', v_base_minor,
      'discount_minor', v_disc_minor,
      'surcharge_minor', v_surcharge_minor,
      'tax_minor', 0,
      'due_now_minor', v_total_minor,
      'due_later_minor', 0,
      'amount_minor', v_total_minor
    ));

    return jsonb_build_object(
      'ok', not v_requires_quote and cardinality(v_blocked) = 0,
      'calc_code', 'B',
      'calculation_version', 1,
      'currency', v_cur,
      'billing_mode', v_billing_mode,
      'pricing_status', case when v_requires_quote then 'QUOTE_REQUIRED' when coalesce(v_total_minor, 0) = 0 then 'FREE' else 'PRICED' end,
      'trial_remaining', case when v_trial.allowance_granted is not null then greatest(0, v_trial.allowance_granted - v_trial.used_count) else null end,
      'credits_remaining', coalesce(v_cred.credits_remaining, 0),
      'rate_version_ids', v_rate_ids,
      'rate_version_refs', v_rate_refs,
      'lines', v_lines,
      'inclusions', v_inclusions,
      'exclusions', v_exclusions,
      'assumptions', v_assumptions,
      'formula_summary', coalesce(v_lines -> 0 ->> 'formula', ''),
      'subtotal_minor', v_base_minor,
      'discount_minor', v_disc_minor,
      'surcharge_minor', v_surcharge_minor,
      'tax_minor', 0,
      'total_due_now_minor', v_total_minor,
      'total_due_later_minor', 0,
      'total_minor', v_total_minor,
      'requires_quote', v_requires_quote,
      'blocked_reasons', to_jsonb(v_blocked),
      'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Sample handling + sample goods + follow-on sample credit rebate
  v_contract := public._pricing_resolve_contract_rate(v_org_id, 'sample', v_plan_code, v_wh_code, v_country, null, coalesce(v_div_code, 'SRC'), v_as_of, v_sim_sched);
  if v_contract.id is not null and (
    v_contract.rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') or v_contract.amount_minor is not null
  ) then
    v_rate_status := v_contract.rate_status;
    v_base_minor := v_contract.amount_minor;
    v_rate_ids := array_append(v_rate_ids, v_contract.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'customer_contract_rates', 'id', v_contract.id, 'version', v_contract.version));
    if v_rate_status = 'DISABLED' then
      v_blocked := array_append(v_blocked, 'RATE_DISABLED');
    elsif v_rate_status in ('UNSET', 'QUOTE_REQUIRED') or (v_rate_status <> 'INCLUDED' and v_base_minor is null) then
      v_requires_quote := true;
      v_blocked := array_append(v_blocked, 'QUOTE_REQUIRED');
    elsif v_rate_status = 'INCLUDED' then
      v_base_minor := 0;
    end if;
  else
  select s.* into v_svc
    from public.service_rate_versions s
   where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, v_as_of, v_sim_sched)
     and s.service_code = 'sample'
     and s.currency = v_cur
     and (s.plan_code is null or s.plan_code = v_plan_code)
     and (s.country is null or s.country = v_country)
     and (s.warehouse_code is null or s.warehouse_code = v_wh_code)
     and (s.division_code is null or s.division_code = coalesce(v_div_code, 'SRC'))
     and (s.rfq_tier is null or s.rfq_tier = v_rfq_tier)
     and (s.location_tier is null or s.location_tier = v_loc_tier)
     and (s.certificate_scope is null or s.certificate_scope = v_cert_scope)
     and (s.media_scope is null or s.media_scope = v_media_scope)
   order by ((s.plan_code is not null)::int * 8 + (s.warehouse_code is not null)::int * 4 + (s.country is not null)::int * 2 + (s.division_code is not null)::int) desc,
            s.effective_from desc nulls last, s.version desc
   limit 1;

  if v_svc.id is not null then
    v_rate_status := v_svc.rate_status;
    v_base_minor := v_svc.amount_minor;
    v_rate_ids := array_append(v_rate_ids, v_svc.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'service_rate_versions', 'id', v_svc.id, 'version', v_svc.version));
    if v_rate_status = 'DISABLED' then
      v_blocked := array_append(v_blocked, 'RATE_DISABLED');
    elsif v_rate_status in ('UNSET', 'QUOTE_REQUIRED') or (v_rate_status <> 'INCLUDED' and v_base_minor is null) then
      v_requires_quote := true;
      v_blocked := array_append(v_blocked, 'QUOTE_REQUIRED');
    elsif v_rate_status = 'INCLUDED' then
      v_base_minor := 0;
    end if;
    if v_svc.sample_max_qty is not null and v_qty > v_svc.sample_max_qty then
      v_blocked := array_append(v_blocked, 'SAMPLE_MAX_QTY_EXCEEDED');
    end if;
  else
    v_legacy_fee := public.current_service_price('sample', v_cur);
    v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: current_service_price(''sample'')');
    if v_legacy_fee is null then
      v_rate_status := 'QUOTE_REQUIRED'; v_base_minor := null; v_requires_quote := true; v_blocked := array['QUOTE_REQUIRED'];
    else
      v_rate_status := 'FIXED'; v_base_minor := v_legacy_fee;
    end if;
  end if;
  end if;

  v_goods_minor := coalesce(v_sample_unit_minor, 0) * v_qty::bigint;
  if v_svc.id is not null and v_svc.sample_credit_eligible and v_follow_on_minor is not null and v_svc.sample_credit_max_bp is not null then
    v_sample_credit_minor := least(
      coalesce(v_base_minor, 0) + v_goods_minor,
      public.pricing_apply_bp(v_follow_on_minor, v_svc.sample_credit_max_bp, v_cur)
    );
  end if;

  if not v_requires_quote and v_base_minor is not null then
    v_total_minor := v_base_minor + v_goods_minor;
  end if;

  v_lines := jsonb_build_array(jsonb_build_object(
    'code', 'sample_handling', 'label', 'Sample handling fee',
    'rate_status', v_rate_status,
    'display_state', case when v_requires_quote then 'QUOTE_REQUIRED' else public.pricing_classify(v_base_minor, v_rate_status) end,
    'formula', case when v_requires_quote then 'QUOTE_REQUIRED' when v_base_minor = 0 then 'FREE' else format('fixed(%s)', v_base_minor) end,
    'base_minor', v_base_minor, 'qty', 1, 'unit', 'per_request', 'unit_rate_minor', v_base_minor,
    'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'due_now_minor', v_base_minor, 'due_later_minor', 0, 'amount_minor', v_base_minor
  ));
  if v_goods_minor > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'sample_goods', 'label', 'Sample units', 'rate_status', 'USAGE', 'display_state', 'CHARGEABLE',
      'formula', format('%s * %s', v_qty, v_sample_unit_minor), 'base_minor', v_goods_minor, 'qty', v_qty, 'unit', 'per_unit',
      'unit_rate_minor', v_sample_unit_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'due_now_minor', v_goods_minor, 'due_later_minor', 0, 'amount_minor', v_goods_minor
    ));
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'B',
    'calculation_version', 1,
    'currency', v_cur,
    'billing_mode', case when v_requires_quote then 'quote_required' when coalesce(v_total_minor, 0) = 0 then 'free' else 'fee' end,
    'pricing_status', case when v_requires_quote then 'QUOTE_REQUIRED' when coalesce(v_total_minor, 0) = 0 then 'FREE' else 'PRICED' end,
    'sample_credit_rebate_minor', v_sample_credit_minor,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', v_inclusions, 'exclusions', v_exclusions, 'assumptions', v_assumptions,
    'formula_summary', format('handling(%s)+goods(%s)', coalesce(v_base_minor::text, 'QUOTE_REQUIRED'), v_goods_minor),
    'subtotal_minor', v_total_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_total_minor, 'total_due_later_minor', 0, 'total_minor', v_total_minor,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked), 'staff_only_details', '{}'::jsonb
  );
end $function$;

revoke all on function public._pricing_calc_b_rfq_sample(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_b_rfq_sample(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_c_sourcing(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_prod_id uuid := nullif(btrim(coalesce(p_request ->> 'product_id', '')), '')::uuid;
  v_cat_id uuid := nullif(btrim(coalesce(p_request ->> 'category_id', '')), '')::uuid;
  v_qty integer := greatest(1, coalesce((p_request ->> 'qty')::integer, 1));
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'mode', ''), 'auto')));
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_sup_cost_unit bigint := (p_request ->> 'supplier_cost_minor')::bigint;
  v_order_val bigint := (p_request ->> 'order_value_minor')::bigint;
  v_tier_unit bigint := null;
  v_tier_cur text;
  v_prod public.products;

  v_contract public.customer_contract_rates;
  v_pcv public.purchasing_commission_versions;
  v_comm public.commercial_rule_versions;
  v_pct public.purchasing_commission_tiers;
  v_comm_mode text;
  v_comm_minor bigint := null;
  v_rate_bp integer := null;
  v_flat_minor bigint := null;
  v_floor_minor bigint := null;
  v_min_margin_bp integer := null;
  v_markup_bp integer := null;
  v_sell_unit bigint := null;
  v_goods_total bigint := null;
  v_total_minor bigint := null;
  v_margin_bp integer := null;
  v_below_min_margin boolean := false;
  v_disclose boolean := true;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_formula text := '';
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_prod_id is not null then
    select * into v_prod from public.products where id = v_prod_id;
    v_cat_id := coalesce(v_cat_id, v_prod.category_id);
    select pt.unit_price_cents, pt.currency into v_tier_unit, v_tier_cur
      from public.price_tiers pt
     where pt.product_id = v_prod_id and pt.min_qty <= v_qty
     order by pt.min_qty desc limit 1;
    if v_tier_unit is not null and v_tier_cur <> v_cur then
      v_tier_unit := public.convert_amount(v_tier_unit, v_tier_cur, v_cur, null);
    end if;
    if v_sup_cost_unit is null then
      select pc.supplier_cost_cents into v_sup_cost_unit from public.product_costs pc where pc.product_id = v_prod_id;
    end if;
  end if;

  if v_order_val is null and v_tier_unit is not null then
    v_order_val := v_tier_unit * v_qty::bigint;
  elsif v_order_val is null and v_sup_cost_unit is not null then
    v_order_val := v_sup_cost_unit * v_qty::bigint;
  end if;

  select cr.* into v_comm
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_cur
   order by (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc limit 1;
  if v_comm.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_comm.id);
    v_min_margin_bp := v_comm.sourcing_min_margin_bp;
  end if;

  if v_mode = 'resale' or (v_mode = 'auto' and v_sup_cost_unit is not null and (p_request ? 'markup_bp' or v_prod.markup_pct is not null or (v_comm.id is not null and v_comm.default_catalog_markup_bp is not null))) then
    -- Resale mode
    v_contract := public._pricing_resolve_contract_rate(v_org_id, 'sourcing_resale', null, null, v_country, v_prod_id, 'SRC', v_as_of, v_sim_sched);
    if v_contract.id is not null and v_contract.rate_bp is not null then
      v_markup_bp := v_contract.rate_bp;
      v_rate_ids := array_append(v_rate_ids, v_contract.id);
    elsif p_request ? 'markup_bp' and (p_request ->> 'markup_bp') is not null then
      v_markup_bp := (p_request ->> 'markup_bp')::integer;
    elsif v_prod.markup_pct is not null then
      v_markup_bp := round(v_prod.markup_pct * 100)::integer;
    elsif v_comm.id is not null and v_comm.default_catalog_markup_bp is not null then
      v_markup_bp := v_comm.default_catalog_markup_bp;
    end if;

    if v_sup_cost_unit is null or v_markup_bp is null then
      v_requires_quote := true;
      v_blocked := array['QUOTE_REQUIRED'];
      v_formula := 'RESALE_UNSET -> QUOTE_REQUIRED';
    else
      if v_comm.id is not null and v_comm.catalog_max_markup_bp is not null and v_markup_bp > v_comm.catalog_max_markup_bp then
        v_markup_bp := v_comm.catalog_max_markup_bp;
      end if;
      v_sell_unit := v_sup_cost_unit + public.pricing_apply_bp(v_sup_cost_unit, v_markup_bp, v_cur);
      if v_prod.min_price_cents is not null then
        v_sell_unit := greatest(v_sell_unit, v_prod.min_price_cents);
      end if;
      v_goods_total := v_sell_unit * v_qty::bigint;
      v_total_minor := v_goods_total;
      if v_sell_unit > 0 then
        v_margin_bp := floor(((v_sell_unit - v_sup_cost_unit)::numeric * 10000.0) / v_sell_unit::numeric)::integer;
        if v_min_margin_bp is not null and v_margin_bp < v_min_margin_bp then
          v_below_min_margin := true;
        end if;
      end if;
      v_formula := format('unit_sell(%s) * qty(%s)', v_sell_unit, v_qty);
      v_lines := jsonb_build_array(jsonb_build_object(
        'code', 'sourcing_resale', 'label', 'Sourcing goods (resale)',
        'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_total_minor, 'USAGE'),
        'formula', v_formula, 'base_minor', v_total_minor, 'qty', v_qty, 'unit', 'per_unit',
        'unit_rate_minor', v_sell_unit, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'due_now_minor', v_total_minor, 'due_later_minor', 0, 'amount_minor', v_total_minor
      ));
    end if;

    return jsonb_build_object(
      'ok', not v_requires_quote, 'calc_code', 'C', 'calculation_version', 1, 'mode', 'resale',
      'currency', v_cur, 'unit_price_minor', v_sell_unit, 'below_min_margin', v_below_min_margin,
      'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
      'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', v_assumptions || jsonb_build_array('Resale mode hides supplier cost & markup from customer projection'),
      'formula_summary', v_formula,
      'subtotal_minor', v_total_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', v_total_minor, 'total_due_later_minor', 0, 'total_minor', v_total_minor,
      'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
      'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
        'supplier_cost_minor', case when v_sup_cost_unit is not null then v_sup_cost_unit * v_qty::bigint else null end,
        'markup_bp', v_markup_bp, 'margin_bp', v_margin_bp, 'min_margin_bp', v_min_margin_bp, 'below_min_margin', v_below_min_margin
      )) else '{}'::jsonb end
    );
  end if;

  -- Commission mode: Precedence contract -> purchasing_commission_versions -> commercial_rule_versions
  v_contract := public._pricing_resolve_contract_rate(v_org_id, 'purchasing_commission', null, null, v_country, v_prod_id, 'SRC', v_as_of, v_sim_sched);
  if v_contract.id is not null and (v_contract.rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') or v_contract.amount_minor is not null or v_contract.rate_bp is not null) then
    v_rate_ids := array_append(v_rate_ids, v_contract.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'customer_contract_rates', 'id', v_contract.id, 'version', v_contract.version));
    if v_contract.rate_status in ('UNSET','QUOTE_REQUIRED') then
      v_requires_quote := true; v_blocked := array['QUOTE_REQUIRED'];
    elsif v_contract.rate_status = 'DISABLED' then
      v_blocked := array['RATE_DISABLED'];
    elsif v_contract.rate_status = 'INCLUDED' then
      v_comm_minor := 0;
    elsif v_contract.rate_status = 'FIXED' then
      v_comm_minor := v_contract.amount_minor;
    else
      v_rate_bp := v_contract.rate_bp;
      v_comm_minor := public.pricing_apply_bp(coalesce(v_order_val, 0), v_rate_bp, v_cur);
    end if;
    v_min_margin_bp := coalesce(v_contract.min_margin_bp, v_min_margin_bp);
  else
    select p.* into v_pcv
      from public.purchasing_commission_versions p
     where public._pricing_is_row_effective(p.status, p.approved_by, p.effective_from, p.effective_to, v_as_of, v_sim_sched)
       and p.currency = v_cur
       and (p.org_id is null or p.org_id = v_org_id)
       and (p.category_id is null or p.category_id = v_cat_id)
       and (p.division_code is null or p.division_code = coalesce(nullif(upper(btrim(coalesce(p_request ->> 'division_code', ''))), ''), 'SRC'))
       and (p.min_order_value_minor is null or coalesce(v_order_val, 0) >= p.min_order_value_minor)
       and (p.max_order_value_minor is null or coalesce(v_order_val, 0) <= p.max_order_value_minor)
     order by ((p.org_id is not null)::int * 2 + (p.category_id is not null)::int) desc, p.effective_from desc nulls last, p.version desc
     limit 1;

    if v_pcv.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_pcv.id);
      v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'purchasing_commission_versions', 'id', v_pcv.id, 'version', v_pcv.version));
      v_disclose := v_pcv.disclose_to_customer;
      v_min_margin_bp := coalesce(v_pcv.min_margin_bp, v_min_margin_bp);
      if v_pcv.rate_status = 'DISABLED' then
        v_blocked := array['RATE_DISABLED'];
      elsif v_pcv.rate_status in ('UNSET','QUOTE_REQUIRED') then
        v_requires_quote := true; v_blocked := array['QUOTE_REQUIRED'];
      elsif v_pcv.rate_status = 'INCLUDED' then
        v_comm_minor := 0;
      else
        v_comm_mode := coalesce(v_pcv.commission_mode, case when v_pcv.rate_status = 'TIERED' then 'tiered' when v_pcv.rate_status = 'FIXED' then 'flat' else 'bp' end);
        if v_comm_mode = 'tiered' then
          select t.* into v_pct
            from public.purchasing_commission_tiers t
           where t.rate_version_id = v_pcv.id
             and coalesce(v_order_val, 0) >= t.min_order_value_minor
             and (t.max_order_value_minor is null or coalesce(v_order_val, 0) <= t.max_order_value_minor)
           order by t.min_order_value_minor desc
           limit 1;
          if v_pct.id is null then
            v_requires_quote := true; v_blocked := array['QUOTE_REQUIRED'];
          else
            v_comm_minor := coalesce(v_pct.amount_minor, 0) + coalesce(public.pricing_apply_bp(coalesce(v_order_val, 0), v_pct.rate_bp, v_cur), 0);
            if v_pct.floor_amount_minor is not null then
              v_comm_minor := greatest(v_comm_minor, v_pct.floor_amount_minor);
              v_floor_minor := v_pct.floor_amount_minor;
            end if;
          end if;
        elsif v_comm_mode = 'flat' then
          v_comm_minor := v_pcv.amount_minor;
        elsif v_comm_mode = 'max_of' then
          v_comm_minor := greatest(coalesce(public.pricing_apply_bp(coalesce(v_order_val, 0), v_pcv.rate_bp, v_cur), 0), coalesce(v_pcv.amount_minor, 0));
        elsif v_comm_mode = 'sum' then
          v_comm_minor := coalesce(public.pricing_apply_bp(coalesce(v_order_val, 0), v_pcv.rate_bp, v_cur), 0) + coalesce(v_pcv.amount_minor, 0);
        else
          v_comm_minor := public.pricing_apply_bp(coalesce(v_order_val, 0), v_pcv.rate_bp, v_cur);
        end if;
        if v_comm_minor is not null then
          if v_pcv.min_amount_minor is not null then v_comm_minor := greatest(v_comm_minor, v_pcv.min_amount_minor); end if;
          if v_pcv.max_amount_minor is not null then v_comm_minor := least(v_comm_minor, v_pcv.max_amount_minor); end if;
        end if;
      end if;
    elsif v_comm.id is not null and (v_comm.sourcing_commission_bp is not null or v_comm.sourcing_commission_flat_minor is not null) then
      v_comm_mode := coalesce(v_comm.sourcing_commission_mode, 'bp');
      if v_comm_mode = 'flat' then v_comm_minor := v_comm.sourcing_commission_flat_minor;
      elsif v_comm_mode = 'max_of' then v_comm_minor := greatest(coalesce(public.pricing_apply_bp(coalesce(v_order_val, 0), v_comm.sourcing_commission_bp, v_cur), 0), coalesce(v_comm.sourcing_commission_flat_minor, 0));
      elsif v_comm_mode = 'sum' then v_comm_minor := coalesce(public.pricing_apply_bp(coalesce(v_order_val, 0), v_comm.sourcing_commission_bp, v_cur), 0) + coalesce(v_comm.sourcing_commission_flat_minor, 0);
      else v_comm_minor := public.pricing_apply_bp(coalesce(v_order_val, 0), v_comm.sourcing_commission_bp, v_cur);
      end if;
    else
      v_requires_quote := true;
      v_blocked := array['QUOTE_REQUIRED'];
    end if;
  end if;

  if not v_requires_quote and cardinality(v_blocked) = 0 and v_comm_minor is not null then
    v_goods_total := coalesce(v_order_val, 0);
    v_total_minor := v_goods_total + v_comm_minor;
    v_formula := format('goods(%s) + commission(%s)', v_goods_total, v_comm_minor);
    v_lines := jsonb_build_array(
      jsonb_build_object(
        'code', 'goods', 'label', 'Goods subtotal', 'rate_status', 'USAGE', 'display_state', 'CHARGEABLE',
        'formula', format('order_value(%s)', v_goods_total), 'base_minor', v_goods_total, 'qty', v_qty, 'unit', 'per_order',
        'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0, 'due_now_minor', v_goods_total, 'due_later_minor', 0, 'amount_minor', v_goods_total
      ),
      jsonb_build_object(
        'code', 'purchasing_commission', 'label', 'Purchasing commission', 'rate_status', case when v_comm_minor = 0 then 'FIXED' else 'PERCENTAGE' end,
        'display_state', public.pricing_classify(v_comm_minor, 'FIXED'),
        'formula', coalesce(v_comm_mode, 'bp') || case when v_floor_minor is not null then format(' (floor %s)', v_floor_minor) else '' end,
        'base_minor', v_comm_minor, 'qty', 1, 'unit', 'per_order',
        'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0, 'due_now_minor', v_comm_minor, 'due_later_minor', 0, 'amount_minor', v_comm_minor
      )
    );
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'C', 'calculation_version', 1, 'mode', 'commission', 'currency', v_cur,
    'commission_minor', case when v_disclose or p_can_see_costs then v_comm_minor else null end,
    'tier_floor_applied', v_floor_minor,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
    'assumptions', v_assumptions,
    'formula_summary', coalesce(nullif(v_formula, ''), 'QUOTE_REQUIRED'),
    'subtotal_minor', v_total_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_total_minor, 'total_due_later_minor', 0, 'total_minor', v_total_minor,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'commission_minor', v_comm_minor, 'min_margin_bp', v_min_margin_bp, 'floor_minor', v_floor_minor
    )) else '{}'::jsonb end
  );
end $function$;

revoke all on function public._pricing_calc_c_sourcing(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_c_sourcing(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_d_branding(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_prod_id uuid := nullif(btrim(coalesce(p_request ->> 'product_id', '')), '')::uuid;
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_plan_code text := nullif(lower(btrim(coalesce(p_request ->> 'plan_code', ''))), '');
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_artwork_route text := lower(btrim(coalesce(nullif(p_request ->> 'artwork_route', ''), 'package')));
  v_rev_no integer := greatest(0, coalesce((p_request ->> 'revision_no')::integer, 0));
  v_qty integer := greatest(1, coalesce((p_request ->> 'qty')::integer, 1));
  v_custom_pkg boolean := coalesce((p_request ->> 'custom_packaging')::boolean, false);
  v_pack_labour boolean := coalesce((p_request ->> 'pack_labour')::boolean, false);
  v_sample_setup boolean := coalesce((p_request ->> 'sample_setup')::boolean, false);
  v_methods jsonb := coalesce(p_request -> 'methods', '[]'::jsonb);
  v_cost_minor bigint := (p_request ->> 'cost_minor')::bigint;
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_br public.brand_rate_versions;
  v_bm public.brand_method_rates;
  v_m jsonb;
  v_m_code text;
  v_m_pkg text;
  v_m_qty integer;
  v_m_colours integer;
  v_m_amt bigint;

  v_lines jsonb := '[]'::jsonb;
  v_inclusions jsonb := '[]'::jsonb;
  v_exclusions jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_subtotal bigint := 0;
  v_design_minor bigint := null;
  v_billable_revs integer := 0;
  v_rev_minor bigint := 0;
  v_pkg_minor bigint := 0;
  v_labour_minor bigint := 0;
  v_sample_minor bigint := 0;
  v_deposit_minor bigint := 0;
  v_balance_minor bigint := 0;
  v_disc_res jsonb;
  v_disc_minor bigint := 0;
  v_total_minor bigint := 0;
  v_has_box_method boolean := false;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
  v_overlap_prevented boolean := false;
begin
  perform public.pricing_currency_exponent(v_cur);

  select b.* into v_br
    from public.brand_rate_versions b
   where public._pricing_is_row_effective(b.status, b.approved_by, b.effective_from, b.effective_to, v_as_of, v_sim_sched)
     and b.currency = v_cur
     and (b.product_id is null or b.product_id = v_prod_id)
     and (b.plan_code is null or b.plan_code = v_plan_code)
     and (b.country is null or b.country = v_country)
     and (b.division_code is null or b.division_code = coalesce(nullif(upper(btrim(coalesce(p_request ->> 'division_code', ''))), ''), 'MMB'))
   order by ((b.product_id is not null)::int * 4 + (b.plan_code is not null)::int * 2 + (b.country is not null)::int) desc,
            b.effective_from desc nulls last, b.version desc
   limit 1;

  if v_br.id is null or v_br.rate_status in ('UNSET', 'QUOTE_REQUIRED') then
    v_requires_quote := true;
    v_blocked := array['QUOTE_REQUIRED'];
    return jsonb_build_object(
      'ok', false, 'calc_code', 'D', 'calculation_version', 1, 'currency', v_cur,
      'rate_version_ids', '[]'::jsonb, 'rate_version_refs', '[]'::jsonb,
      'lines', jsonb_build_array(jsonb_build_object(
        'code', 'brand_quote', 'label', 'Make My Brand quote', 'rate_status', 'UNSET',
        'display_state', 'QUOTE_REQUIRED', 'formula', 'UNSET -> QUOTE_REQUIRED', 'amount_minor', null
      )),
      'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', jsonb_build_array('Brand rate version unset; routed to QUOTE_REQUIRED'),
      'formula_summary', 'QUOTE_REQUIRED',
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', true, 'blocked_reasons', to_jsonb(v_blocked), 'staff_only_details', '{}'::jsonb
    );
  end if;

  if v_br.rate_status = 'DISABLED' then
    return jsonb_build_object(
      'ok', false, 'calc_code', 'D', 'calculation_version', 1, 'currency', v_cur,
      'rate_version_ids', array[v_br.id], 'rate_version_refs', '[]'::jsonb,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', jsonb_build_array('Brand rate disabled'),
      'formula_summary', 'RATE_DISABLED',
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', false, 'blocked_reasons', jsonb_build_array('RATE_DISABLED'), 'staff_only_details', '{}'::jsonb
    );
  end if;

  v_rate_ids := array_append(v_rate_ids, v_br.id);
  v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'brand_rate_versions', 'id', v_br.id, 'version', v_br.version));

  -- 1) Design / Artwork (Package vs Standalone vs Logo Only; Package includes logo-only and included_revisions — NEVER rebill!)
  if v_artwork_route = 'package' then
    v_design_minor := coalesce(v_br.artwork_package_minor, v_br.amount_minor);
    if v_design_minor is null then v_requires_quote := true; v_blocked := array_append(v_blocked, 'ARTWORK_PACKAGE_UNSET'); end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'artwork_package', 'label', 'Branding design package',
      'rate_status', case when v_design_minor is null then 'UNSET' else 'FIXED' end,
      'display_state', case when v_design_minor is null then 'QUOTE_REQUIRED' else public.pricing_classify(v_design_minor, 'FIXED') end,
      'formula', coalesce(format('package_fixed(%s)', v_design_minor), 'QUOTE_REQUIRED'),
      'base_minor', v_design_minor, 'qty', 1, 'unit', 'per_package', 'amount_minor', v_design_minor
    ));
    v_subtotal := v_subtotal + coalesce(v_design_minor, 0);
    v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object(
      'code', 'logo_only', 'reason', 'Included in branding package (never rebilled)'
    ));
    if coalesce((p_request ->> 'include_logo_addon')::boolean, false) then
      v_overlap_prevented := true;
    end if;
  elsif v_artwork_route = 'standalone' then
    v_design_minor := v_br.artwork_standalone_minor;
    if v_design_minor is null then v_requires_quote := true; v_blocked := array_append(v_blocked, 'ARTWORK_STANDALONE_UNSET'); end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'artwork_standalone', 'label', 'Standalone artwork design',
      'rate_status', case when v_design_minor is null then 'UNSET' else 'FIXED' end,
      'display_state', case when v_design_minor is null then 'QUOTE_REQUIRED' else public.pricing_classify(v_design_minor, 'FIXED') end,
      'formula', coalesce(format('standalone_fixed(%s)', v_design_minor), 'QUOTE_REQUIRED'),
      'base_minor', v_design_minor, 'qty', 1, 'unit', 'per_package', 'amount_minor', v_design_minor
    ));
    v_subtotal := v_subtotal + coalesce(v_design_minor, 0);
  elsif v_artwork_route = 'logo_only' then
    v_design_minor := v_br.logo_only_minor;
    if v_design_minor is null then v_requires_quote := true; v_blocked := array_append(v_blocked, 'LOGO_ONLY_UNSET'); end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'logo_only', 'label', 'Logo design only',
      'rate_status', case when v_design_minor is null then 'UNSET' else 'FIXED' end,
      'display_state', case when v_design_minor is null then 'QUOTE_REQUIRED' else public.pricing_classify(v_design_minor, 'FIXED') end,
      'formula', coalesce(format('logo_fixed(%s)', v_design_minor), 'QUOTE_REQUIRED'),
      'base_minor', v_design_minor, 'qty', 1, 'unit', 'per_package', 'amount_minor', v_design_minor
    ));
    v_subtotal := v_subtotal + coalesce(v_design_minor, 0);
  end if;

  -- 2) Revisions (first included_revisions are INCLUDED = 0, never rebilled)
  if v_rev_no > 0 then
    v_billable_revs := greatest(0, v_rev_no - coalesce(v_br.included_revisions, 0));
    if v_br.included_revisions is not null and v_br.included_revisions > 0 then
      v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object(
        'code', 'included_revisions', 'count', least(v_rev_no, v_br.included_revisions),
        'reason', format('First %s revision(s) included', v_br.included_revisions)
      ));
    end if;
    if v_billable_revs > 0 then
      if v_br.extra_revision_minor is null then
        v_requires_quote := true; v_blocked := array_append(v_blocked, 'EXTRA_REVISION_UNSET');
      else
        v_rev_minor := v_billable_revs::bigint * v_br.extra_revision_minor;
        v_subtotal := v_subtotal + v_rev_minor;
      end if;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'extra_revisions', 'label', 'Extra proof revisions',
        'rate_status', case when v_br.extra_revision_minor is null then 'UNSET' else 'USAGE' end,
        'display_state', case when v_br.extra_revision_minor is null then 'QUOTE_REQUIRED' else public.pricing_classify(v_rev_minor, 'USAGE') end,
        'formula', format('max(0, %s - %s) * %s', v_rev_no, coalesce(v_br.included_revisions, 0), v_br.extra_revision_minor),
        'base_minor', v_rev_minor, 'qty', v_billable_revs, 'unit', 'per_revision', 'amount_minor', case when v_br.extra_revision_minor is null then null else v_rev_minor end
      ));
    else
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'revisions_included', 'label', 'Proof revisions', 'rate_status', 'INCLUDED',
        'display_state', 'INCLUDED', 'formula', format('%s <= %s included', v_rev_no, coalesce(v_br.included_revisions, 0)),
        'base_minor', 0, 'qty', v_rev_no, 'unit', 'per_revision', 'amount_minor', 0
      ));
    end if;
  end if;

  -- 3) Physical branding methods (setup + unit + extra colour)
  for v_m in select value from jsonb_array_elements(v_methods) loop
    v_m_code := lower(btrim(coalesce(v_m ->> 'method_code', '')));
    v_m_pkg := nullif(lower(btrim(coalesce(v_m ->> 'packaging_kind', ''))), '');
    v_m_qty := greatest(1, coalesce((v_m ->> 'qty')::integer, v_qty));
    v_m_colours := greatest(1, coalesce((v_m ->> 'colours')::integer, 1));
    if v_m_code in ('box', 'inserts', 'sticker') then v_has_box_method := true; end if;

    select bm.* into v_bm
      from public.brand_method_rates bm
     where public._pricing_is_row_effective(bm.status, bm.approved_by, bm.effective_from, bm.effective_to, v_as_of, v_sim_sched)
       and bm.currency = v_cur
       and bm.method_code = v_m_code
       and (bm.packaging_kind is null or bm.packaging_kind = v_m_pkg)
       and (bm.country is null or bm.country = v_country)
     order by ((bm.packaging_kind is not null)::int * 2 + (bm.country is not null)::int) desc, bm.effective_from desc nulls last, bm.version desc
     limit 1;

    if v_bm.id is null or v_bm.rate_status in ('UNSET', 'QUOTE_REQUIRED') then
      v_requires_quote := true;
      v_blocked := array_append(v_blocked, 'METHOD_UNSET:' || v_m_code);
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'method:' || v_m_code, 'label', 'Branding method: ' || v_m_code,
        'rate_status', 'UNSET', 'display_state', 'QUOTE_REQUIRED', 'amount_minor', null
      ));
      continue;
    elsif v_bm.rate_status = 'DISABLED' then
      v_blocked := array_append(v_blocked, 'RATE_DISABLED:' || v_m_code);
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'method:' || v_m_code, 'label', 'Branding method: ' || v_m_code,
        'rate_status', 'DISABLED', 'display_state', 'DISABLED', 'amount_minor', null
      ));
      continue;
    end if;
    if v_bm.min_qty is not null and v_m_qty < v_bm.min_qty then
      v_blocked := array_append(v_blocked, 'BELOW_MOQ:' || v_m_code);
    end if;

    v_rate_ids := array_append(v_rate_ids, v_bm.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'brand_method_rates', 'id', v_bm.id, 'method_code', v_m_code, 'version', v_bm.version));
    v_m_amt := coalesce(v_bm.setup_plate_minor, 0)
      + (v_m_qty::bigint * coalesce(v_bm.per_unit_minor, v_bm.amount_minor, 0))
      + (greatest(0, v_m_colours - 1)::bigint * coalesce(v_bm.per_colour_minor, 0));
    v_subtotal := v_subtotal + v_m_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'method:' || v_m_code, 'label', 'Physical branding: ' || v_m_code,
      'rate_status', v_bm.rate_status, 'display_state', public.pricing_classify(v_m_amt, v_bm.rate_status),
      'formula', format('setup(%s) + %s*unit(%s) + %s*colour(%s)', coalesce(v_bm.setup_plate_minor, 0), v_m_qty, coalesce(v_bm.per_unit_minor, v_bm.amount_minor, 0), greatest(0, v_m_colours - 1), coalesce(v_bm.per_colour_minor, 0)),
      'base_minor', v_m_amt, 'qty', v_m_qty, 'unit', 'per_unit', 'amount_minor', v_m_amt
    ));
  end loop;

  -- 4) Custom packaging (suppressed as overlap if package/method already provides box/packaging inclusion!)
  if v_custom_pkg then
    if v_artwork_route = 'package' and v_has_box_method then
      v_overlap_prevented := true;
      v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object(
        'code', 'custom_packaging', 'reason', 'Already covered by branding method box line (overlap prevented)'
      ));
    else
      if v_br.custom_packaging_moq is not null and v_qty < v_br.custom_packaging_moq then
        v_blocked := array_append(v_blocked, 'BELOW_PACKAGING_MOQ');
      end if;
      v_pkg_minor := coalesce(v_br.custom_packaging_setup_minor, 0) + (v_qty::bigint * coalesce(v_br.custom_packaging_unit_minor, 0));
      v_subtotal := v_subtotal + v_pkg_minor;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'custom_packaging', 'label', 'Custom packaging',
        'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_pkg_minor, 'USAGE'),
        'formula', format('setup(%s) + %s*unit(%s)', coalesce(v_br.custom_packaging_setup_minor, 0), v_qty, coalesce(v_br.custom_packaging_unit_minor, 0)),
        'base_minor', v_pkg_minor, 'qty', v_qty, 'unit', 'per_unit', 'amount_minor', v_pkg_minor
      ));
    end if;
  end if;

  -- 5) Pack labour (in package route, included if pack_labour_unit_minor = 0 or included)
  if v_pack_labour then
    if v_artwork_route = 'package' and coalesce(v_br.pack_labour_unit_minor, 0) = 0 and coalesce(v_br.pack_labour_base_minor, 0) = 0 then
      v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object('code', 'pack_labour', 'reason', 'Pack labour free/included in package'));
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'pack_labour', 'label', 'Custom pack labour', 'rate_status', 'FIXED', 'display_state', 'FREE',
        'formula', 'FREE', 'base_minor', 0, 'qty', v_qty, 'unit', 'per_unit', 'amount_minor', 0
      ));
    else
      v_labour_minor := coalesce(v_br.pack_labour_base_minor, 0) + (v_qty::bigint * coalesce(v_br.pack_labour_unit_minor, 0));
      v_subtotal := v_subtotal + v_labour_minor;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'pack_labour', 'label', 'Custom pack labour', 'rate_status', 'USAGE',
        'display_state', public.pricing_classify(v_labour_minor, 'USAGE'),
        'formula', format('base(%s)+%s*unit(%s)', coalesce(v_br.pack_labour_base_minor, 0), v_qty, coalesce(v_br.pack_labour_unit_minor, 0)),
        'base_minor', v_labour_minor, 'qty', v_qty, 'unit', 'per_unit', 'amount_minor', v_labour_minor
      ));
    end if;
  end if;

  if v_sample_setup and v_br.sample_setup_minor is not null then
    v_sample_minor := v_br.sample_setup_minor;
    v_subtotal := v_subtotal + v_sample_minor;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'sample_setup', 'label', 'Brand sample setup', 'rate_status', 'FIXED',
      'display_state', public.pricing_classify(v_sample_minor, 'FIXED'),
      'formula', format('fixed(%s)', v_sample_minor), 'base_minor', v_sample_minor, 'qty', 1, 'unit', 'per_request', 'amount_minor', v_sample_minor
    ));
  end if;

  v_disc_res := public._pricing_apply_discounts(
    v_subtotal, v_org_id, 'brand', 'MMB', v_plan_code, v_country, p_request ->> 'promo_code',
    v_cur, v_as_of, v_sim_sched, null, null, v_cost_minor, null
  );
  v_disc_minor := coalesce((v_disc_res ->> 'discount_minor')::bigint, 0);
  v_total_minor := greatest(0::bigint, v_subtotal - v_disc_minor);

  if v_br.deposit_bp is not null and not v_requires_quote then
    v_deposit_minor := public.pricing_apply_bp(v_total_minor, v_br.deposit_bp, v_cur);
    v_balance_minor := v_total_minor - v_deposit_minor;
  else
    v_deposit_minor := v_total_minor;
    v_balance_minor := 0;
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'D', 'calculation_version', 1, 'currency', v_cur,
    'artwork_route', v_artwork_route,
    'overlap_prevented', v_overlap_prevented,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', v_inclusions, 'exclusions', v_exclusions,
    'assumptions', v_assumptions || jsonb_build_array('Package route includes logo design and included revisions without rebilling'),
    'formula_summary', format('subtotal(%s) - disc(%s) = %s', v_subtotal, v_disc_minor, v_total_minor),
    'subtotal_minor', v_subtotal, 'discount_minor', v_disc_minor, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', case when v_requires_quote then null else v_deposit_minor end,
    'total_due_later_minor', case when v_requires_quote then null else v_balance_minor end,
    'total_minor', case when v_requires_quote then null else v_total_minor end,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', case when p_can_see_costs and v_cost_minor is not null then jsonb_build_object(
      'cost_minor', v_cost_minor,
      'margin_bp', case when v_total_minor > 0 then floor(((v_total_minor - v_cost_minor)::numeric * 10000.0) / v_total_minor::numeric)::integer else null end
    ) else '{}'::jsonb end
  );
end $function$;

revoke all on function public._pricing_calc_d_branding(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_d_branding(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_e_turnkey(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'mode', ''), 'project')));
  v_service text := nullif(lower(btrim(coalesce(p_request ->> 'service_code', ''))), '');
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_custom_branded boolean := coalesce((p_request ->> 'custom_branded')::boolean, false);
  v_drawing_ver integer := (p_request ->> 'drawing_version')::integer;
  v_proposed_fee bigint := (p_request ->> 'proposed_fee_minor')::bigint;
  v_quote_lines jsonb := coalesce(p_request -> 'quote_lines', '[]'::jsonb);
  v_person_days jsonb := coalesce(p_request -> 'person_days', '[]'::jsonb);
  v_expenses jsonb := coalesce(p_request -> 'expenses', '[]'::jsonb);
  v_include_coord boolean := coalesce((p_request ->> 'include_coordination')::boolean, false);
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  -- Visit China params
  v_start_on date := (p_request ->> 'start_on')::date;
  v_end_on date := (p_request ->> 'end_on')::date;
  v_travellers integer := coalesce((p_request ->> 'travellers')::integer, 1);
  v_visa_letters integer := coalesce((p_request ->> 'visa_letters')::integer, 0);
  v_car_days integer := coalesce((p_request ->> 'car_days')::integer, 0);
  v_pickups integer := coalesce((p_request ->> 'airport_pickups')::integer, 0);
  v_hotel_help boolean := coalesce((p_request ->> 'hotel_help')::boolean, false);
  v_days integer;

  v_comm public.commercial_rule_versions;
  v_tv public.tk_service_versions;
  v_tv_extra public.tk_service_versions;
  v_pdr public.tk_person_day_rates;
  v_has_typed_trip boolean := false;
  v_legacy_trip jsonb;

  v_lines jsonb := '[]'::jsonb;
  v_inclusions jsonb := '[]'::jsonb;
  v_exclusions jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_subtotal bigint := 0;
  v_equip_total bigint := 0;
  v_equip_cost bigint := 0;
  v_coord_applied boolean := false;
  v_coord_minor bigint := 0;
  v_coord_duplicate_prevented boolean := false;
  v_am_waived boolean := false;
  v_needs_approval boolean := false;
  v_mult numeric := null;
  v_dep_bp integer := null;
  v_deposit_minor bigint := null;
  v_balance_minor bigint := null;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
  v_elem jsonb;
  v_amt bigint;
  v_free_drawings integer;
  v_am_thresh bigint;
  v_extra_trav integer;
begin
  perform public.pricing_currency_exponent(v_cur);

  select cr.* into v_comm
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_cur
   order by (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc limit 1;
  if v_comm.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_comm.id);
    if v_comm.tk_approval_multiplier is not null then v_mult := v_comm.tk_approval_multiplier; end if;
  end if;

  -- Visit China branch
  if v_mode in ('visit_china', 'both') then
    select exists (
      select 1 from public.tk_service_versions ts
       where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
         and ts.service_code = 'visit_china' and ts.currency = v_cur
         and (ts.country is null or ts.country = v_country)
         and (ts.division_code is null or ts.division_code in ('TK', 'ALL'))
    ) into v_has_typed_trip;

    if not v_has_typed_trip then
      -- Legacy fallback: call tk_trip_estimate
      v_legacy_trip := public.tk_trip_estimate(v_start_on, v_end_on, v_travellers, v_visa_letters, v_car_days, v_pickups, v_hotel_help);
      v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: tk_trip_estimate');
      v_subtotal := v_subtotal + coalesce((v_legacy_trip ->> 'list_cents')::bigint, 0);
      v_lines := v_lines || coalesce(v_legacy_trip -> 'lines', '[]'::jsonb);
    else
      if v_start_on is null or v_end_on is null or v_end_on < v_start_on then
        v_blocked := array_append(v_blocked, 'INVALID_DATES');
      else
        v_days := v_end_on - v_start_on + 1;
        if v_comm.id is not null and v_comm.tk_trip_max_days is not null and v_days > v_comm.tk_trip_max_days then
          v_blocked := array_append(v_blocked, 'TRIP_TOO_LONG');
        end if;
        if v_comm.id is not null and v_comm.tk_trip_max_travellers is not null and v_travellers > v_comm.tk_trip_max_travellers then
          v_blocked := array_append(v_blocked, 'TOO_MANY_TRAVELLERS');
        end if;
        if v_comm.id is not null and v_comm.tk_trip_max_pickups is not null and v_pickups > v_comm.tk_trip_max_pickups then
          v_blocked := array_append(v_blocked, 'TOO_MANY_PICKUPS');
        end if;

        select ts.* into v_tv from public.tk_service_versions ts
         where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
           and ts.service_code = 'visit_china' and ts.currency = v_cur
           and (ts.country is null or ts.country = v_country)
           and (ts.division_code is null or ts.division_code in ('TK', 'ALL'))
         order by (ts.country is not null)::int desc, ts.effective_from desc nulls last, ts.version desc limit 1;
        v_rate_ids := array_append(v_rate_ids, v_tv.id);
        v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'tk_service_versions', 'id', v_tv.id, 'service_code', 'visit_china', 'version', v_tv.version));
        if coalesce((p_request ->> 'standalone')::boolean, false) and not v_tv.standalone_allowed then
          v_blocked := array_append(v_blocked, 'STANDALONE_NOT_ALLOWED');
        end if;
        v_amt := v_days::bigint * coalesce(v_tv.amount_minor, 0);
        v_subtotal := v_subtotal + v_amt;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'code', 'visit_china', 'label', 'Visit China', 'rate_status', v_tv.rate_status,
          'display_state', public.pricing_classify(v_amt, v_tv.rate_status),
          'formula', format('%s days * %s (includes %s travellers)', v_days, v_tv.amount_minor, coalesce(v_tv.included_travellers, 0)),
          'qty', v_days, 'unit', 'per_trip', 'unit_rate_minor', v_tv.amount_minor, 'amount_minor', v_amt
        ));
        v_extra_trav := case when v_tv.included_travellers is not null then greatest(0, v_travellers - v_tv.included_travellers) else 0 end;
        if v_extra_trav > 0 then
          v_amt := (v_days * v_extra_trav)::bigint * coalesce(v_tv.extra_traveller_day_minor, 0);
          v_subtotal := v_subtotal + v_amt;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'extra_traveller', 'label', 'Extra travellers', 'rate_status', 'USAGE',
            'display_state', public.pricing_classify(v_amt, 'USAGE'),
            'formula', format('%s days * %s extra * %s', v_days, v_extra_trav, coalesce(v_tv.extra_traveller_day_minor, 0)),
            'qty', v_days * v_extra_trav, 'unit', 'per_traveller_day', 'amount_minor', v_amt
          ));
        end if;
        if v_visa_letters > 0 then
          select ts.* into v_tv_extra from public.tk_service_versions ts
           where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
             and ts.service_code = 'visa_letter' and ts.currency = v_cur
             and (ts.country is null or ts.country = v_country)
             and (ts.division_code is null or ts.division_code in ('TK', 'ALL'))
           order by (ts.country is not null)::int desc, ts.version desc limit 1;
          v_amt := v_visa_letters::bigint * coalesce(v_tv_extra.amount_minor, 0);
          v_subtotal := v_subtotal + v_amt;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'visa_letter', 'label', 'Visa letters', 'rate_status', coalesce(v_tv_extra.rate_status, 'FIXED'), 'display_state', public.pricing_classify(v_amt, 'FIXED'), 'qty', v_visa_letters, 'amount_minor', v_amt));
        end if;
        if v_car_days > 0 then
          select ts.* into v_tv_extra from public.tk_service_versions ts
           where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
             and ts.service_code = 'car_driver' and ts.currency = v_cur
             and (ts.country is null or ts.country = v_country)
             and (ts.division_code is null or ts.division_code in ('TK', 'ALL'))
           order by (ts.country is not null)::int desc, ts.version desc limit 1;
          v_amt := v_car_days::bigint * coalesce(v_tv_extra.amount_minor, 0);
          v_subtotal := v_subtotal + v_amt;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'car_driver', 'label', 'Car & driver', 'rate_status', coalesce(v_tv_extra.rate_status, 'USAGE'), 'display_state', public.pricing_classify(v_amt, 'USAGE'), 'qty', v_car_days, 'amount_minor', v_amt));
        end if;
        if v_pickups > 0 then
          select ts.* into v_tv_extra from public.tk_service_versions ts
           where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
             and ts.service_code = 'airport_pickup' and ts.currency = v_cur
             and (ts.country is null or ts.country = v_country)
             and (ts.division_code is null or ts.division_code in ('TK', 'ALL'))
           order by (ts.country is not null)::int desc, ts.version desc limit 1;
          v_amt := v_pickups::bigint * coalesce(v_tv_extra.amount_minor, 0);
          v_subtotal := v_subtotal + v_amt;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'airport_pickup', 'label', 'Airport pickup', 'rate_status', coalesce(v_tv_extra.rate_status, 'USAGE'), 'display_state', public.pricing_classify(v_amt, 'USAGE'), 'qty', v_pickups, 'amount_minor', v_amt));
        end if;
        if v_hotel_help then
          select ts.* into v_tv_extra from public.tk_service_versions ts
           where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
             and ts.service_code = 'hotel_help' and ts.currency = v_cur
             and (ts.country is null or ts.country = v_country)
             and (ts.division_code is null or ts.division_code in ('TK', 'ALL'))
           order by (ts.country is not null)::int desc, ts.version desc limit 1;
          v_amt := coalesce(v_tv_extra.amount_minor, 0);
          v_subtotal := v_subtotal + v_amt;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'hotel_help', 'label', 'Hotel help', 'rate_status', 'FIXED', 'display_state', public.pricing_classify(v_amt, 'FIXED'), 'qty', 1, 'amount_minor', v_amt));
        end if;
      end if;
    end if;
  end if;

  -- Turnkey Project branch
  if v_mode in ('project', 'both') then
    -- Equipment lines
    for v_elem in select value from jsonb_array_elements(v_quote_lines) loop
      v_amt := greatest(0::bigint, coalesce((v_elem ->> 'qty')::bigint, 1) * coalesce((v_elem ->> 'unit_sell_minor')::bigint, 0));
      v_equip_total := v_equip_total + v_amt;
      if p_can_see_costs and (v_elem ->> 'cost_minor') is not null then
        v_equip_cost := v_equip_cost + greatest(0::bigint, coalesce((v_elem ->> 'qty')::bigint, 1) * (v_elem ->> 'cost_minor')::bigint);
      end if;
    end loop;
    if v_equip_total > 0 then
      v_subtotal := v_subtotal + v_equip_total;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'equipment', 'label', 'Turnkey equipment', 'rate_status', 'USAGE', 'display_state', 'CHARGEABLE',
        'formula', format('sum(quote_lines)=%s', v_equip_total), 'base_minor', v_equip_total, 'qty', 1, 'amount_minor', v_equip_total
      ));
    end if;

    -- Single service fee / drawing / AM waiver check
    if v_service is not null and v_service <> 'visit_china' then
      select ts.* into v_tv from public.tk_service_versions ts
       where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
         and ts.service_code = v_service and ts.currency = v_cur
         and (ts.country is null or ts.country = v_country)
         and (ts.division_code is null or ts.division_code in ('TK', 'ALL'))
       order by (ts.country is not null)::int desc, ts.effective_from desc nulls last, ts.version desc limit 1;

      if v_tv.id is not null then
        v_rate_ids := array_append(v_rate_ids, v_tv.id);
        v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'tk_service_versions', 'id', v_tv.id, 'service_code', v_service, 'version', v_tv.version));
        v_mult := coalesce(v_tv.approval_multiplier, v_mult);
      end if;

      if v_service = 'layout_drawing' and v_drawing_ver is not null then
        v_free_drawings := coalesce(v_tv.free_drawings_allowance, v_comm.tk_free_drawing_allowance, 0);
        if v_drawing_ver <= v_free_drawings then
          v_amt := 0;
          v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object('code', 'layout_drawing', 'reason', format('Drawing v%s within free allowance (%s)', v_drawing_ver, v_free_drawings)));
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'layout_drawing', 'label', 'Layout drawing', 'rate_status', 'INCLUDED', 'display_state', 'INCLUDED',
            'formula', format('v%s <= free_allowance(%s)', v_drawing_ver, v_free_drawings), 'base_minor', 0, 'qty', 1, 'amount_minor', 0
          ));
        else
          v_amt := coalesce(v_tv.extra_drawing_minor, public.pricing_apply_bp(v_equip_total, coalesce(v_tv.extra_drawing_bp, v_comm.tk_extra_drawing_bp), v_cur), v_tv.amount_minor);
          if v_amt is null then
            v_requires_quote := true; v_blocked := array_append(v_blocked, 'DRAWING_RATE_UNSET');
          else
            v_subtotal := v_subtotal + v_amt;
            v_lines := v_lines || jsonb_build_array(jsonb_build_object(
              'code', 'layout_drawing', 'label', 'Extra layout drawing', 'rate_status', 'FIXED', 'display_state', public.pricing_classify(v_amt, 'FIXED'),
              'formula', format('v%s > free_allowance(%s) -> %s', v_drawing_ver, v_free_drawings, v_amt), 'base_minor', v_amt, 'qty', 1, 'amount_minor', v_amt
            ));
          end if;
        end if;
      elsif v_service = 'account_manager' then
        v_am_thresh := coalesce(v_tv.am_waiver_threshold_minor, v_comm.tk_am_waiver_threshold_minor);
        if v_am_thresh is not null and v_equip_total >= v_am_thresh then
          v_am_waived := true;
          v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object('code', 'account_manager', 'reason', format('Waived: equipment %s >= threshold %s', v_equip_total, v_am_thresh)));
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'account_manager', 'label', 'Account manager fee (waived)', 'rate_status', 'INCLUDED', 'display_state', 'INCLUDED',
            'formula', 'AM_WAIVED', 'base_minor', 0, 'qty', 1, 'amount_minor', 0
          ));
        elsif v_tv.id is not null and v_tv.amount_minor is not null then
          v_subtotal := v_subtotal + v_tv.amount_minor;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'account_manager', 'label', 'Account manager fee', 'rate_status', v_tv.rate_status, 'display_state', public.pricing_classify(v_tv.amount_minor, v_tv.rate_status),
            'formula', format('fixed(%s)', v_tv.amount_minor), 'base_minor', v_tv.amount_minor, 'qty', 1, 'amount_minor', v_tv.amount_minor
          ));
        else
          v_requires_quote := true; v_blocked := array_append(v_blocked, 'AM_RATE_UNSET');
        end if;
      elsif v_service = 'coordination' then
        v_coord_applied := true;
        v_coord_minor := coalesce(v_tv.amount_minor, public.pricing_apply_bp(v_equip_total, v_tv.coordination_bp, v_cur));
        if v_coord_minor is null then
          v_requires_quote := true; v_blocked := array_append(v_blocked, 'COORDINATION_UNSET');
        else
          v_subtotal := v_subtotal + v_coord_minor;
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'coordination', 'label', 'Turnkey coordination', 'rate_status', v_tv.rate_status, 'display_state', public.pricing_classify(v_coord_minor, v_tv.rate_status),
            'formula', format('coordination(%s)', v_coord_minor), 'base_minor', v_coord_minor, 'qty', 1, 'amount_minor', v_coord_minor
          ));
        end if;
      elsif v_tv.id is not null and v_tv.amount_minor is not null then
        v_amt := coalesce(v_proposed_fee, v_tv.amount_minor);
        if v_mult is not null and v_proposed_fee is not null and v_tv.amount_minor > 0 and v_proposed_fee > (v_tv.amount_minor * v_mult) then
          v_needs_approval := true;
        end if;
        v_subtotal := v_subtotal + v_amt;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'code', v_service, 'label', 'Turnkey service: ' || v_service, 'rate_status', v_tv.rate_status, 'display_state', public.pricing_classify(v_amt, v_tv.rate_status),
          'formula', format('fee(%s)', v_amt), 'base_minor', v_amt, 'qty', 1, 'amount_minor', v_amt
        ));
      end if;
    end if;

    -- Coordination charge (no duplicate coordination: if already billed as service='coordination', do NOT charge coordination_bp again!)
    if v_include_coord and v_equip_total > 0 then
      if v_coord_applied then
        v_coord_duplicate_prevented := true;
        v_inclusions := v_inclusions || jsonb_build_array(jsonb_build_object('code', 'coordination_bp', 'reason', 'Duplicate coordination charge prevented (already billed once)'));
      else
        select ts.* into v_tv from public.tk_service_versions ts
         where public._pricing_is_row_effective(ts.status, ts.approved_by, ts.effective_from, ts.effective_to, v_as_of, v_sim_sched)
           and ts.service_code = 'coordination' and ts.currency = v_cur
           and (ts.country is null or ts.country = v_country)
           and (ts.division_code is null or ts.division_code in ('TK', 'ALL'))
         order by (ts.country is not null)::int desc, ts.effective_from desc nulls last, ts.version desc limit 1;
        if v_tv.id is not null and (v_tv.coordination_bp is not null or v_tv.rate_bp is not null) then
          v_coord_minor := public.pricing_apply_bp(v_equip_total, coalesce(v_tv.coordination_bp, v_tv.rate_bp), v_cur);
          v_coord_applied := true;
          v_subtotal := v_subtotal + v_coord_minor;
          v_rate_ids := array_append(v_rate_ids, v_tv.id);
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'code', 'coordination', 'label', 'Turnkey coordination', 'rate_status', 'PERCENTAGE', 'display_state', public.pricing_classify(v_coord_minor, 'PERCENTAGE'),
            'formula', format('equip(%s) * %s/10000', v_equip_total, coalesce(v_tv.coordination_bp, v_tv.rate_bp)),
            'base_minor', v_coord_minor, 'qty', 1, 'amount_minor', v_coord_minor
          ));
        end if;
      end if;
    end if;

    -- Person-day rates
    for v_elem in select value from jsonb_array_elements(v_person_days) loop
      select p.* into v_pdr from public.tk_person_day_rates p
       where public._pricing_is_row_effective(p.status, p.approved_by, p.effective_from, p.effective_to, v_as_of, v_sim_sched)
         and p.role_code = (v_elem ->> 'role_code') and p.currency = v_cur
         and (p.country is null or p.country = v_country)
       order by (p.country is not null)::int desc, p.effective_from desc nulls last, p.version desc limit 1;
      if v_pdr.id is not null and v_pdr.amount_minor is not null then
        v_amt := public.pricing_round_half_up(coalesce((v_elem ->> 'days')::numeric, 0) * v_pdr.amount_minor, v_cur)
               + public.pricing_round_half_up(coalesce((v_elem ->> 'overtime_hours')::numeric, 0) * coalesce(v_pdr.overtime_hourly_minor, 0), v_cur)
               + public.pricing_round_half_up(coalesce((v_elem ->> 'travel_days')::numeric, 0) * coalesce(v_pdr.travel_allowance_day_minor, 0), v_cur);
        v_subtotal := v_subtotal + v_amt;
        v_rate_ids := array_append(v_rate_ids, v_pdr.id);
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'code', 'person_day:' || v_pdr.role_code, 'label', 'Person-days: ' || v_pdr.role_code,
          'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_amt, 'USAGE'),
          'base_minor', v_amt, 'qty', coalesce((v_elem ->> 'days')::numeric, 1), 'unit', 'per_person_day', 'amount_minor', v_amt
        ));
      end if;
    end loop;

    -- Rebill expenses (cost stripped from customer)
    for v_elem in select value from jsonb_array_elements(v_expenses) loop
      v_amt := coalesce((v_elem ->> 'rebill_minor')::bigint, 0);
      v_subtotal := v_subtotal + v_amt;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'expense:' || coalesce(v_elem ->> 'expense_kind', 'other'), 'label', 'Project expense',
        'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_amt, 'USAGE'),
        'base_minor', v_amt, 'qty', coalesce((v_elem ->> 'qty')::numeric, 1), 'amount_minor', v_amt
      ));
    end loop;
  end if;

  if v_comm.id is not null then
    v_dep_bp := case when v_custom_branded then v_comm.tk_deposit_custom_bp else v_comm.tk_deposit_bp end;
  end if;
  if v_dep_bp is null then
    v_dep_bp := case when v_custom_branded then public.tk_deposit_pct_custom() * 100 else public.tk_deposit_pct() * 100 end;
  end if;
  if not v_requires_quote and v_dep_bp is not null then
    v_deposit_minor := public.pricing_apply_bp(v_subtotal, v_dep_bp, v_cur);
    v_balance_minor := v_subtotal - v_deposit_minor;
  elsif not v_requires_quote and v_subtotal > 0 then
    v_assumptions := v_assumptions || jsonb_build_array('Deposit percentage unset; manual quote or full-balance confirmation required');
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'E', 'calculation_version', 1, 'currency', v_cur,
    'am_waived', v_am_waived, 'needs_approval', v_needs_approval,
    'no_duplicate_coordination', v_coord_duplicate_prevented,
    'deposit_bp', v_dep_bp,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', v_inclusions, 'exclusions', v_exclusions, 'assumptions', v_assumptions,
    'formula_summary', format('turnkey_subtotal=%s, deposit_bp=%s', v_subtotal, v_dep_bp),
    'subtotal_minor', case when v_requires_quote then null else v_subtotal end,
    'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_deposit_minor, 'total_due_later_minor', v_balance_minor,
    'total_minor', case when v_requires_quote then null else v_subtotal end,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'factory_cost_minor', v_equip_cost,
      'approval_multiplier', v_mult
    )) else '{}'::jsonb end
  );
end $function$;

revoke all on function public._pricing_calc_e_turnkey(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_e_turnkey(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_f_moq_pool(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_pool_id uuid := nullif(btrim(coalesce(p_request ->> 'pool_id', '')), '')::uuid;
  v_prod_id uuid := nullif(btrim(coalesce(p_request ->> 'product_id', '')), '')::uuid;
  v_cat_id uuid := nullif(btrim(coalesce(p_request ->> 'category_id', '')), '')::uuid;
  v_pledge_qty integer := greatest(1, coalesce((p_request ->> 'pledge_qty')::integer, 1));
  v_funded_qty integer := (p_request ->> 'funded_qty')::integer;
  v_reserved_qty integer := coalesce((p_request ->> 'reserved_qty')::integer, 0);
  v_target_qty integer := (p_request ->> 'target_qty')::integer;
  v_max_unit_price bigint := (p_request ->> 'max_unit_price_minor')::bigint;
  v_sup_unit_cost bigint := (p_request ->> 'supplier_unit_cost_minor')::bigint;
  v_paid_deposit bigint := coalesce((p_request ->> 'paid_deposit_minor')::bigint, 0);
  v_pool_status text := lower(btrim(coalesce(nullif(p_request ->> 'pool_status', ''), 'open')));
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_pool public.pools;
  v_prv public.pool_rate_versions;
  v_comm public.commercial_rule_versions;
  v_unit_price bigint := (p_request ->> 'unit_price_minor')::bigint;
  v_effective_qty integer;
  v_shortage_qty integer := 0;
  v_is_funded boolean := false;
  v_dep_bp integer := null;
  v_part_fee bigint := 0;
  v_subtotal bigint := null;
  v_deposit_minor bigint := null;
  v_balance_minor bigint := null;
  v_refund_minor bigint := 0;
  v_max_breached boolean := false;
  v_margin_bp integer := null;
  v_min_margin_bp integer := null;
  v_markup_bp integer := null;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_pool_id is not null then
    select * into v_pool from public.pools where id = v_pool_id;
    v_prod_id := coalesce(v_prod_id, v_pool.product_id);
    v_target_qty := coalesce(v_target_qty, v_pool.target_qty);
    v_pool_status := coalesce(nullif(p_request ->> 'pool_status', ''), v_pool.status::text, 'open');
    if v_funded_qty is null then
      select coalesce(sum(qty), 0)::integer into v_funded_qty from public.pool_pledges where pool_id = v_pool_id and status = 'paid';
    end if;
    if (p_request ->> 'reserved_qty') is null then
      select coalesce(sum(qty), 0)::integer into v_reserved_qty from public.pool_pledges where pool_id = v_pool_id and status = 'pending';
    end if;
  end if;

  v_funded_qty := coalesce(v_funded_qty, v_pledge_qty);
  v_target_qty := coalesce(v_target_qty, v_funded_qty);
  v_effective_qty := greatest(v_pledge_qty, v_funded_qty);
  v_shortage_qty := greatest(0, v_target_qty - v_funded_qty);
  v_is_funded := (v_funded_qty >= v_target_qty);

  if v_cat_id is null and v_prod_id is not null then
    select pr.category_id into v_cat_id from public.products pr where pr.id = v_prod_id;
  end if;

  select p.* into v_prv
    from public.pool_rate_versions p
   where public._pricing_is_row_effective(p.status, p.approved_by, p.effective_from, p.effective_to, v_as_of, v_sim_sched)
     and p.currency = v_cur
     and (p.product_id is null or p.product_id = v_prod_id)
     and (p.category_id is null or p.category_id = v_cat_id)
     and (p.country is null or p.country = v_country)
   order by ((p.product_id is not null)::int * 4 + (p.category_id is not null)::int * 2 + (p.country is not null)::int) desc, p.effective_from desc nulls last, p.version desc
   limit 1;

  select cr.* into v_comm
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_cur
   order by (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc limit 1;

  if v_prv.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_prv.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'pool_rate_versions', 'id', v_prv.id, 'version', v_prv.version));
    if v_prv.rate_status = 'DISABLED' then
      return jsonb_build_object(
        'ok', false, 'calc_code', 'F', 'calculation_version', 1, 'currency', v_cur,
        'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
        'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
        'formula_summary', 'RATE_DISABLED', 'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', false, 'blocked_reasons', jsonb_build_array('RATE_DISABLED'), 'staff_only_details', '{}'::jsonb
      );
    end if;
    v_dep_bp := v_prv.deposit_bp;
    v_part_fee := coalesce(v_prv.participation_fee_minor, 0);
    v_markup_bp := v_prv.rate_bp;
    v_min_margin_bp := v_prv.min_margin_bp;
  end if;
  if v_comm.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_comm.id);
    v_dep_bp := coalesce(v_dep_bp, v_comm.pool_deposit_bp);
    v_markup_bp := coalesce(v_markup_bp, v_comm.pool_markup_bp);
    v_min_margin_bp := coalesce(v_min_margin_bp, v_comm.pool_min_margin_bp);
  end if;
  v_dep_bp := coalesce(v_dep_bp, case when v_pool.id is not null then v_pool.deposit_pct * 100 else null end);

  if v_unit_price is null then
    if v_sup_unit_cost is not null and v_markup_bp is not null then
      v_unit_price := v_sup_unit_cost + public.pricing_apply_bp(v_sup_unit_cost, v_markup_bp, v_cur);
    elsif v_prod_id is not null then
      -- Legacy fallback: pool_unit_price
      v_unit_price := public.pool_unit_price(v_prod_id, v_effective_qty, v_cur, v_pool.fx_rate_id);
      v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: pool_unit_price');
    end if;
  end if;

  if v_unit_price is null then
    v_requires_quote := true;
    v_blocked := array_append(v_blocked, 'QUOTE_REQUIRED');
  else
    if v_max_unit_price is not null and coalesce(v_prv.enforce_max_unit_price, v_pool.enforce_max_unit_price, true) and v_unit_price > v_max_unit_price then
      v_max_breached := true;
      v_blocked := array_append(v_blocked, 'MAX_UNIT_PRICE_BREACHED');
    end if;

    v_subtotal := (v_unit_price * v_pledge_qty::bigint) + v_part_fee;
    v_deposit_minor := case when v_dep_bp is not null then public.pricing_apply_bp(v_unit_price * v_pledge_qty::bigint, v_dep_bp, v_cur) + v_part_fee else null end;
    if v_pool_status in ('failed', 'cancelled') or v_max_breached then
      v_refund_minor := v_paid_deposit;
      v_balance_minor := 0;
    elsif v_deposit_minor is not null then
      v_balance_minor := greatest(0::bigint, v_subtotal - greatest(v_paid_deposit, v_deposit_minor));
      if v_paid_deposit > v_subtotal then
        v_refund_minor := v_paid_deposit - v_subtotal;
      end if;
    else
      v_requires_quote := true;
      v_blocked := array_append(v_blocked, 'DEPOSIT_UNSET');
    end if;

    if v_sup_unit_cost is not null and v_unit_price > 0 then
      v_margin_bp := floor(((v_unit_price - v_sup_unit_cost)::numeric * 10000.0) / v_unit_price::numeric)::integer;
    end if;

    v_lines := jsonb_build_array(jsonb_build_object(
      'code', 'pool_goods', 'label', 'MOQ pool allocation', 'rate_status', 'TIERED',
      'display_state', public.pricing_classify(v_unit_price * v_pledge_qty::bigint, 'TIERED'),
      'formula', format('%s units * %s (funded=%s, reserved=%s, shortage=%s)', v_pledge_qty, v_unit_price, v_funded_qty, v_reserved_qty, v_shortage_qty),
      'base_minor', v_unit_price * v_pledge_qty::bigint, 'qty', v_pledge_qty, 'unit', 'per_unit',
      'unit_rate_minor', v_unit_price, 'due_now_minor', v_deposit_minor, 'due_later_minor', v_balance_minor,
      'amount_minor', v_unit_price * v_pledge_qty::bigint
    ));
    if v_part_fee > 0 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'pool_participation', 'label', 'Pool participation fee', 'rate_status', 'FIXED',
        'display_state', public.pricing_classify(v_part_fee, 'FIXED'), 'base_minor', v_part_fee, 'qty', 1,
        'due_now_minor', v_part_fee, 'due_later_minor', 0, 'amount_minor', v_part_fee
      ));
    end if;
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'F', 'calculation_version', 1, 'currency', v_cur,
    'unit_price_minor', v_unit_price,
    'funded_qty', v_funded_qty, 'reserved_qty', v_reserved_qty, 'target_qty', v_target_qty,
    'shortage_qty', v_shortage_qty, 'pool_funded', v_is_funded,
    'deposit_bp', v_dep_bp, 'deposit_minor', v_deposit_minor, 'balance_minor', v_balance_minor,
    'refund_minor', v_refund_minor, 'max_unit_price_breached', v_max_breached,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
    'assumptions', v_assumptions || jsonb_build_array('Only funded (paid) pledges count toward MOQ target; pending/reserved lapses at settlement'),
    'formula_summary', format('unit=%s * qty=%s, dep=%s, bal=%s, refund=%s', v_unit_price, v_pledge_qty, v_deposit_minor, v_balance_minor, v_refund_minor),
    'subtotal_minor', v_subtotal, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_deposit_minor, 'total_due_later_minor', v_balance_minor, 'total_minor', v_subtotal,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'supplier_unit_cost_minor', v_sup_unit_cost, 'pool_markup_bp', v_markup_bp, 'pool_margin_bp', v_margin_bp, 'min_margin_bp', v_min_margin_bp
    )) else '{}'::jsonb end
  );
end $function$;

revoke all on function public._pricing_calc_f_moq_pool(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_f_moq_pool(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_g_dropship(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'quote_mode', ''), 'order')));
  v_country text := upper(btrim(coalesce(nullif(p_request ->> 'country', ''), 'US')));
  v_method text := lower(btrim(coalesce(nullif(p_request ->> 'method', ''), 'standard')));
  v_incoterm text := upper(btrim(coalesce(nullif(p_request ->> 'incoterm', ''), 'DDP')));
  v_pkg_type text := lower(btrim(coalesce(nullif(p_request ->> 'packaging_type', ''), 'standard')));
  v_add_insert boolean := coalesce((p_request ->> 'add_insert')::boolean, false);
  v_add_sticker boolean := coalesce((p_request ->> 'add_sticker')::boolean, false);
  v_add_sig boolean := coalesce((p_request ->> 'add_signature')::boolean, false);
  v_add_prot boolean := coalesce((p_request ->> 'include_protection')::boolean, false);
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_lines_in jsonb := coalesce(p_request -> 'lines', '[]'::jsonb);
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);
  v_plan_code text := coalesce(nullif(lower(btrim(coalesce(p_request ->> 'plan_code', ''))), ''), public._pricing_org_active_plan(nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid));
  v_wh_code text := nullif(upper(btrim(coalesce(p_request ->> 'warehouse_code', ''))), '');

  v_df public.dropship_fee_versions;
  v_fv public.fee_versions;
  v_has_typed_df boolean := false;
  v_has_variants boolean := false;
  v_legacy_q jsonb;
  v_ship_res jsonb;

  v_total_qty integer := 0;
  v_prod_total bigint := 0;
  v_goods_cost_total bigint := 0;
  v_proc_minor bigint := 0;
  v_pkg_minor bigint := 0;
  v_addons_minor bigint := 0;
  v_prot_minor bigint := 0;
  v_ship_minor bigint := 0;
  v_carrier_cost bigint := 0;
  v_landed_minor bigint := 0;
  v_retail_minor bigint := (p_request ->> 'retail_price_minor')::bigint;
  v_retail_res jsonb;
  v_merch_profit bigint := null;
  v_merch_profit_bp integer := null;
  v_octopus_margin bigint := null;
  v_octopus_margin_bp integer := null;

  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_assumptions jsonb := '[]'::jsonb;
  v_elem jsonb;
  v_var public.dropship_variants;
  v_dp public.dropship_products;
  v_tier_cents bigint;
  v_unit_sell bigint;
  v_q integer;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';

  -- Private stock mode
  v_cbm numeric(24,8);
  v_free_days integer := coalesce((p_request ->> 'free_days')::integer, 0);
  v_on_hand integer := coalesce((p_request ->> 'on_hand_qty')::integer, 1);
  v_days integer := greatest(0, coalesce((p_request ->> 'days')::integer, 30) - v_free_days);
begin
  perform public.pricing_currency_exponent(v_cur);

  -- Retail pricing / merchant profit shortcut (ds_price_compute / ds_profit_bp parity)
  if v_mode = 'retail' then
    v_landed_minor := coalesce((p_request ->> 'landed_minor')::bigint, (p_request ->> 'landed_usd_cents')::bigint);
    if v_landed_minor is null then
      return jsonb_build_object(
        'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'retail', 'currency', v_cur,
        'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
        'assumptions', jsonb_build_array('Landed cost required for merchant retail pricing'),
        'formula_summary', 'NO_LANDED', 'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', true, 'blocked_reasons', jsonb_build_array('NO_LANDED'), 'staff_only_details', '{}'::jsonb
      );
    end if;
    if p_request ? 'retail_rule' then
      v_retail_res := public.ds_price_compute(
        v_landed_minor,
        p_request -> 'retail_rule' -> 'bands',
        coalesce(p_request -> 'retail_rule' ->> 'rounding', 'none'),
        (p_request -> 'retail_rule' ->> 'compare_at_bp')::integer,
        coalesce((p_request -> 'retail_rule' ->> 'min_profit_bp')::integer, 0),
        coalesce((p_request ->> 'fx_rate_to_usd')::numeric, 1),
        v_cur
      );
      if not coalesce((v_retail_res ->> 'ok')::boolean, false) then
        return jsonb_build_object(
          'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'retail', 'currency', v_cur,
          'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
          'assumptions', v_assumptions, 'formula_summary', coalesce(v_retail_res ->> 'code', 'INVALID_RETAIL_RULE'),
          'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
          'requires_quote', false, 'blocked_reasons', jsonb_build_array(coalesce(v_retail_res ->> 'code', 'INVALID_RETAIL_RULE')), 'staff_only_details', '{}'::jsonb
        );
      end if;
      v_retail_minor := (v_retail_res ->> 'price_minor')::bigint;
      v_merch_profit_bp := (v_retail_res ->> 'profit_bp')::integer;
    else
      v_merch_profit_bp := public.ds_profit_bp(v_retail_minor, v_landed_minor, coalesce((p_request ->> 'fx_rate_to_usd')::numeric, 1), v_cur);
    end if;
    if v_retail_minor is not null then
      v_merch_profit := v_retail_minor - coalesce((v_retail_res ->> 'landed_minor')::bigint, v_landed_minor);
    end if;
    return jsonb_build_object(
      'ok', true, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'retail', 'currency', v_cur,
      'landed_minor', coalesce((v_retail_res ->> 'landed_minor')::bigint, v_landed_minor),
      'merchant_retail_minor', v_retail_minor, 'merchant_profit_minor', v_merch_profit, 'merchant_profit_bp', v_merch_profit_bp,
      'compare_at_minor', (v_retail_res ->> 'compare_at_minor')::bigint,
      'below_min_profit', coalesce((v_retail_res ->> 'below_min')::boolean, false),
      'lines', jsonb_build_array(jsonb_build_object(
        'code', 'merchant_retail', 'label', 'Merchant retail price', 'rate_status', 'TIERED',
        'display_state', public.pricing_classify(v_retail_minor, 'TIERED'),
        'base_minor', v_retail_minor, 'qty', 1, 'amount_minor', v_retail_minor
      )),
      'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', format('landed=%s -> retail=%s, profit_bp=%s', v_landed_minor, v_retail_minor, v_merch_profit_bp),
      'subtotal_minor', v_retail_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', v_retail_minor, 'total_due_later_minor', 0, 'total_minor', v_retail_minor,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Private stock storage sub-calculator
  if v_mode = 'private_stock' then
    v_cbm := public.pricing_box_volume_cbm(
      (p_request ->> 'box_l_cm')::numeric,
      (p_request ->> 'box_w_cm')::numeric,
      (p_request ->> 'box_h_cm')::numeric,
      coalesce(p_request ->> 'dim_unit', 'cm')
    );
    if v_cbm is null then
      return jsonb_build_object(
        'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'private_stock', 'currency', v_cur,
        'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
        'assumptions', jsonb_build_array('Box dimensions required; NULL never coerced to 0'),
        'formula_summary', 'WEIGHT_SIZE_MISSING',
        'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', true, 'blocked_reasons', jsonb_build_array('WEIGHT_SIZE_MISSING'), 'staff_only_details', '{}'::jsonb
      );
    end if;
    select df.* into v_df from public.dropship_fee_versions df
     where public._pricing_is_row_effective(df.status, df.approved_by, df.effective_from, df.effective_to, v_as_of, v_sim_sched)
       and df.currency = v_cur
       and (df.plan_code is null or df.plan_code = v_plan_code)
       and (df.country is null or df.country = v_country)
       and (df.warehouse_code is null or df.warehouse_code = v_wh_code)
     order by ((df.plan_code is not null)::int * 4 + (df.warehouse_code is not null)::int * 2 + (df.country is not null)::int) desc, df.effective_from desc nulls last, df.version desc limit 1;
    if v_df.id is not null and v_df.rate_status = 'DISABLED' then
      return jsonb_build_object(
        'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'private_stock', 'currency', v_cur,
        'rate_version_ids', array[v_df.id], 'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
        'formula_summary', 'RATE_DISABLED', 'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', false, 'blocked_reasons', jsonb_build_array('RATE_DISABLED'), 'staff_only_details', '{}'::jsonb
      );
    end if;
    if v_df.id is not null and v_df.storage_per_cbm_day_minor is not null then
      v_rate_ids := array_append(v_rate_ids, v_df.id);
      v_proc_minor := public.pricing_round_half_up((v_cbm * v_on_hand * v_days * v_df.storage_per_cbm_day_minor), v_cur);
    else
      select * into v_fv from public.fee_versions where status = 'active' order by created_at desc limit 1;
      if v_fv.id is null or v_fv.storage_per_cbm_day_cents is null then
        return jsonb_build_object(
          'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'private_stock', 'currency', v_cur,
          'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
          'formula_summary', 'QUOTE_REQUIRED',
          'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
          'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
          'requires_quote', true, 'blocked_reasons', jsonb_build_array('QUOTE_REQUIRED'), 'staff_only_details', '{}'::jsonb
        );
      end if;
      v_rate_ids := array_append(v_rate_ids, v_fv.id);
      v_proc_minor := public.pricing_round_half_up((v_cbm * v_on_hand * v_days * v_fv.storage_per_cbm_day_cents), v_cur);
    end if;
    return jsonb_build_object(
      'ok', true, 'calc_code', 'G', 'calculation_version', 1, 'quote_mode', 'private_stock', 'currency', v_cur,
      'unit_cbm', v_cbm, 'billable_days', v_days, 'rate_version_ids', v_rate_ids,
      'lines', jsonb_build_array(jsonb_build_object(
        'code', 'private_storage', 'label', 'Private stock daily CBM storage', 'rate_status', 'USAGE',
        'display_state', public.pricing_classify(v_proc_minor, 'USAGE'),
        'formula', format('%s m3 * %s units * %s billable days', v_cbm, v_on_hand, v_days),
        'base_minor', v_proc_minor, 'qty', v_days, 'unit', 'per_cbm_day', 'amount_minor', v_proc_minor
      )),
      'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', format('cbm=%s * qty=%s * days=%s', v_cbm, v_on_hand, v_days),
      'subtotal_minor', v_proc_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', v_proc_minor, 'total_due_later_minor', 0, 'total_minor', v_proc_minor,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
    );
  end if;

  select df.* into v_df
    from public.dropship_fee_versions df
   where public._pricing_is_row_effective(df.status, df.approved_by, df.effective_from, df.effective_to, v_as_of, v_sim_sched)
     and df.currency = v_cur
     and (df.plan_code is null or df.plan_code = v_plan_code)
     and (df.country is null or df.country = v_country)
     and (df.warehouse_code is null or df.warehouse_code = v_wh_code)
   order by ((df.plan_code is not null)::int * 4 + (df.warehouse_code is not null)::int * 2 + (df.country is not null)::int) desc, df.effective_from desc nulls last, df.version desc
   limit 1;
  v_has_typed_df := (v_df.id is not null);
  v_has_variants := jsonb_array_length(v_lines_in) > 0 and (v_lines_in -> 0 ? 'variant_id');

  -- Legacy fallback when variant lines passed and NO active typed dropship_fee_versions / shipping_rate_versions match this route
  if v_has_variants and not v_has_typed_df and not exists (
    select 1 from public.shipping_rate_versions srv
     where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, v_as_of, v_sim_sched)
       and srv.currency = v_cur
       and (srv.division_code is null or srv.division_code in ('DS', 'ALL'))
       and (srv.country is null or srv.country = v_country)
       and (srv.method is null or srv.method = v_method)
       and (srv.freight_mode is null or srv.freight_mode = 'parcel')
       and (srv.warehouse_code is null or srv.warehouse_code = v_wh_code)
  ) then
    if v_method = 'self_ship' then
      v_legacy_q := public.ds_self_ship_quote(v_lines_in, v_country, case when v_mode = 'catalogue' then 'catalogue' else 'order' end, p_can_see_costs, v_org_id);
    else
      v_legacy_q := public.get_dropship_order_quote(
        v_lines_in, v_country, v_method, v_incoterm,
        coalesce(p_request ->> 'buyer_currency', 'USD'),
        (p_request ->> 'fx_rate_to_usd')::numeric,
        case when v_mode = 'catalogue' then 'catalogue' else 'order' end
      );
    end if;
    if not coalesce((v_legacy_q ->> 'ok')::boolean, false) then
      return jsonb_build_object(
        'ok', false, 'calc_code', 'G', 'calculation_version', 1, 'currency', v_cur,
        'legacy_quote', v_legacy_q, 'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
        'assumptions', jsonb_build_array('Legacy fallback: get_dropship_order_quote / ds_self_ship_quote'),
        'formula_summary', coalesce(v_legacy_q ->> 'code', 'LEGACY_ERROR'),
        'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
        'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
        'requires_quote', false, 'blocked_reasons', jsonb_build_array(coalesce(v_legacy_q ->> 'code', 'LEGACY_ERROR')),
        'staff_only_details', '{}'::jsonb
      );
    end if;
    v_landed_minor := (v_legacy_q ->> 'total_cents')::bigint;
    return jsonb_build_object(
      'ok', true, 'calc_code', 'G', 'calculation_version', 1, 'currency', v_cur,
      'product_minor', (v_legacy_q ->> 'product_cents')::bigint,
      'processing_minor', (v_legacy_q ->> 'processing_cents')::bigint,
      'shipping_minor', (v_legacy_q ->> 'shipping_cents')::bigint,
      'billed_weight_g', (v_legacy_q ->> 'billed_weight_g')::integer,
      'lines', jsonb_build_array(
        jsonb_build_object('code', 'product', 'label', 'Product', 'rate_status', 'USAGE', 'amount_minor', (v_legacy_q ->> 'product_cents')::bigint),
        jsonb_build_object('code', 'processing', 'label', 'Fulfilment processing', 'rate_status', 'USAGE', 'amount_minor', (v_legacy_q ->> 'processing_cents')::bigint),
        jsonb_build_object('code', 'shipping', 'label', 'Shipping', 'rate_status', 'USAGE', 'amount_minor', (v_legacy_q ->> 'shipping_cents')::bigint)
      ),
      'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', jsonb_build_array('Legacy fallback: get_dropship_order_quote'),
      'formula_summary', format('product(%s)+processing(%s)+shipping(%s)', v_legacy_q ->> 'product_cents', v_legacy_q ->> 'processing_cents', v_legacy_q ->> 'shipping_cents'),
      'subtotal_minor', v_landed_minor, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', v_landed_minor, 'total_due_later_minor', 0, 'total_minor', v_landed_minor,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb,
      'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
        'shipping_cost_cents', (v_legacy_q ->> 'shipping_cost_cents')::bigint,
        'shipping_markup_pct', (v_legacy_q ->> 'shipping_markup_pct')::numeric
      )) else '{}'::jsonb end
    );
  end if;

  -- Typed PV2 Dropship engine
  for v_elem in select value from jsonb_array_elements(v_lines_in) loop
    v_q := greatest(1, coalesce((v_elem ->> 'qty')::integer, 1));
    v_total_qty := v_total_qty + v_q;
    if v_elem ? 'variant_id' then
      select * into v_var from public.dropship_variants where id = (v_elem ->> 'variant_id')::uuid;
      select * into v_dp from public.dropship_products where id = v_var.product_id;
      select t.unit_price_cents into v_tier_cents from public.dropship_price_tiers t
       where t.product_id = v_dp.id and t.min_qty <= v_q order by t.min_qty desc limit 1;
      v_unit_sell := case when v_var.pool_kind = 'private' then 0 else greatest(0::bigint, coalesce(v_tier_cents, v_dp.product_price_cents, 0) + coalesce(v_var.price_adjust_cents, 0)) end;
      v_prod_total := v_prod_total + (v_unit_sell * v_q::bigint);
      if p_can_see_costs then
        v_goods_cost_total := v_goods_cost_total + (coalesce(v_var.cost_cents, v_dp.unit_cost_cents, 0) * v_q::bigint);
      end if;
    else
      v_unit_sell := coalesce((v_elem ->> 'unit_sell_minor')::bigint, (v_elem ->> 'unit_price_minor')::bigint, 0);
      v_prod_total := v_prod_total + (v_unit_sell * v_q::bigint);
      if (v_elem ->> 'unit_cost_minor') is not null then
        v_goods_cost_total := v_goods_cost_total + ((v_elem ->> 'unit_cost_minor')::bigint * v_q::bigint);
      end if;
    end if;
  end loop;
  v_total_qty := greatest(1, v_total_qty);

  -- Processing & Packaging Split
  if v_has_typed_df then
    v_rate_ids := array_append(v_rate_ids, v_df.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'dropship_fee_versions', 'id', v_df.id, 'version', v_df.version));
    if v_df.rate_status = 'DISABLED' then
      v_blocked := array_append(v_blocked, 'RATE_DISABLED');
    elsif v_df.pick_pack_first_minor is null then
      v_requires_quote := true; v_blocked := array_append(v_blocked, 'PICK_PACK_UNSET');
    else
      v_proc_minor := v_df.pick_pack_first_minor + (greatest(0, v_total_qty - 1)::bigint * coalesce(v_df.pick_pack_extra_minor, 0));
    end if;
    v_pkg_minor := case v_pkg_type
      when 'protective' then v_df.protective_packaging_minor
      when 'branded' then v_df.branded_packaging_minor
      else v_df.standard_packaging_minor
    end;
    if v_pkg_minor is null then
      v_requires_quote := true; v_blocked := array_append(v_blocked, 'PACKAGING_UNSET:' || v_pkg_type);
      v_pkg_minor := 0;
    end if;
    if v_add_insert then v_addons_minor := v_addons_minor + coalesce(v_df.insert_handling_minor, 0); end if;
    if v_add_sticker then v_addons_minor := v_addons_minor + coalesce(v_df.sticker_handling_minor, 0); end if;
    if v_add_sig then v_addons_minor := v_addons_minor + coalesce(v_df.signature_handling_minor, 0); end if;
  else
    select * into v_fv from public.fee_versions where status = 'active' order by created_at desc limit 1;
    if v_fv.id is null then
      v_requires_quote := true; v_blocked := array_append(v_blocked, 'NO_FEE_VERSION');
    else
      v_rate_ids := array_append(v_rate_ids, v_fv.id);
      v_proc_minor := v_fv.pick_pack_first_cents + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents);
      v_pkg_minor := case v_pkg_type
        when 'protective' then coalesce(v_fv.protective_packaging_cents, v_fv.packaging_cents)
        when 'branded' then coalesce(v_fv.branded_packaging_cents, v_fv.packaging_cents)
        else coalesce(v_fv.standard_packaging_cents, v_fv.packaging_cents)
      end;
      if v_add_insert then v_addons_minor := v_addons_minor + coalesce(v_fv.insert_handling_cents, 0); end if;
      if v_add_sticker then v_addons_minor := v_addons_minor + coalesce(v_fv.sticker_handling_cents, 0); end if;
      if v_add_sig then v_addons_minor := v_addons_minor + coalesce(v_fv.signature_handling_cents, 0); end if;
    end if;
  end if;

  -- Shipping leg via Calculator I
  v_ship_res := public._pricing_calc_i_shipping(
    p_request || jsonb_build_object('division_code', 'DS', 'country', v_country, 'method', v_method, 'currency', v_cur),
    true
  );
  if not coalesce((v_ship_res ->> 'ok')::boolean, false) then
    return v_ship_res || jsonb_build_object('calc_code', 'G', 'staff_only_details', case when p_can_see_costs then coalesce(v_ship_res -> 'staff_only_details', '{}'::jsonb) else '{}'::jsonb end);
  end if;
  v_ship_minor := coalesce((v_ship_res ->> 'total_minor')::bigint, 0);
  v_carrier_cost := coalesce((v_ship_res -> 'staff_only_details' ->> 'carrier_cost_minor')::bigint, 0);

  if v_add_prot and v_has_typed_df then
    v_prot_minor := coalesce(public.pricing_apply_bp(v_prod_total + v_proc_minor + v_pkg_minor + v_addons_minor + v_ship_minor, v_df.protection_fee_bp, v_cur), 0)
      + coalesce(v_df.protection_fee_fixed_minor, 0);
  end if;

  v_landed_minor := v_prod_total + v_proc_minor + v_pkg_minor + v_addons_minor + v_ship_minor + v_prot_minor;

  -- Merchant profit computation (parity with ds_profit_bp / ds_price_compute); Octopus margin stays private!
  if v_retail_minor is null and (p_request ? 'retail_rule') then
    v_retail_res := public.ds_price_compute(
      v_landed_minor,
      p_request -> 'retail_rule' -> 'bands',
      coalesce(p_request -> 'retail_rule' ->> 'rounding', 'none'),
      (p_request -> 'retail_rule' ->> 'compare_at_bp')::integer,
      coalesce((p_request -> 'retail_rule' ->> 'min_profit_bp')::integer, 0),
      coalesce((p_request ->> 'fx_rate_to_usd')::numeric, 1),
      v_cur
    );
    if coalesce((v_retail_res ->> 'ok')::boolean, false) then
      v_retail_minor := (v_retail_res ->> 'price_minor')::bigint;
      v_merch_profit_bp := (v_retail_res ->> 'profit_bp')::integer;
    end if;
  end if;

  if v_retail_minor is not null and v_retail_minor > 0 then
    v_merch_profit := v_retail_minor - v_landed_minor;
    if v_merch_profit_bp is null then
      v_merch_profit_bp := floor((v_merch_profit::numeric * 10000.0) / v_retail_minor::numeric)::integer;
    end if;
  end if;

  if p_can_see_costs and v_landed_minor > 0 then
    v_octopus_margin := v_landed_minor - (v_goods_cost_total + v_carrier_cost);
    v_octopus_margin_bp := floor((v_octopus_margin::numeric * 10000.0) / v_landed_minor::numeric)::integer;
  end if;

  v_lines := jsonb_build_array(
    jsonb_build_object('code', 'product', 'label', 'Product subtotal', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_prod_total, 'USAGE'), 'base_minor', v_prod_total, 'qty', v_total_qty, 'amount_minor', v_prod_total),
    jsonb_build_object('code', 'processing', 'label', 'Pick & pack processing', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_proc_minor, 'USAGE'), 'base_minor', v_proc_minor, 'qty', v_total_qty, 'amount_minor', v_proc_minor),
    jsonb_build_object('code', 'packaging_' || v_pkg_type, 'label', 'Packaging (' || v_pkg_type || ')', 'rate_status', 'FIXED', 'display_state', public.pricing_classify(v_pkg_minor, 'FIXED'), 'base_minor', v_pkg_minor, 'qty', 1, 'amount_minor', v_pkg_minor),
    jsonb_build_object('code', 'shipping', 'label', 'Shipping', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_ship_minor, 'USAGE'), 'base_minor', v_ship_minor, 'qty', 1, 'amount_minor', v_ship_minor)
  );
  if v_addons_minor > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'handling_addons', 'label', 'Insert/sticker/signature handling', 'rate_status', 'FIXED', 'base_minor', v_addons_minor, 'amount_minor', v_addons_minor));
  end if;
  if v_prot_minor > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'payment_protection', 'label', 'Payment protection fee', 'rate_status', 'PERCENTAGE', 'base_minor', v_prot_minor, 'amount_minor', v_prot_minor));
  end if;

  return jsonb_build_object(
    'ok', not v_requires_quote and cardinality(v_blocked) = 0,
    'calc_code', 'G', 'calculation_version', 1, 'currency', v_cur, 'quote_mode', v_mode,
    'product_minor', v_prod_total, 'processing_minor', v_proc_minor, 'packaging_minor', v_pkg_minor,
    'addons_minor', v_addons_minor, 'shipping_minor', v_ship_minor, 'protection_minor', v_prot_minor,
    'landed_minor', v_landed_minor,
    'merchant_retail_minor', v_retail_minor, 'merchant_profit_minor', v_merch_profit, 'merchant_profit_bp', v_merch_profit_bp,
    'billed_weight_g', (v_ship_res ->> 'billed_weight_g')::integer,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', coalesce(v_ship_res -> 'exclusions', '[]'::jsonb),
    'assumptions', v_assumptions || jsonb_build_array('Merchant profit computed from retail - landed; Octopus margin stays staff-private'),
    'formula_summary', format('landed=%s (prod=%s+proc=%s+pkg=%s+addons=%s+ship=%s)', v_landed_minor, v_prod_total, v_proc_minor, v_pkg_minor, v_addons_minor, v_ship_minor),
    'subtotal_minor', case when v_requires_quote then null else v_landed_minor end,
    'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', case when v_requires_quote then null else v_landed_minor end,
    'total_due_later_minor', 0,
    'total_minor', case when v_requires_quote then null else v_landed_minor end,
    'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'goods_cost_minor', v_goods_cost_total,
      'carrier_cost_minor', v_carrier_cost,
      'octopus_margin_minor', v_octopus_margin,
      'octopus_margin_bp', v_octopus_margin_bp
    )) else '{}'::jsonb end
  );
end $function$;

revoke all on function public._pricing_calc_g_dropship(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_g_dropship(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_h_warehouse(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'mode', ''), case when p_request ? 'lots' or p_request ? 'inbound_cartons' then 'estimate' else 'invoice_preview' end)));
  v_plan_code text := nullif(lower(btrim(coalesce(p_request ->> 'plan_code', ''))), '');
  v_wh_code text := nullif(upper(btrim(coalesce(p_request ->> 'warehouse_code', ''))), '');
  v_period date := coalesce((p_request ->> 'period')::date, date_trunc('month', now())::date);
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_days_in_month numeric(24,8) := coalesce(
    (p_request ->> 'days_in_month')::numeric,
    extract(day from ((date_trunc('month', v_period) + interval '1 month') - interval '1 day'))
  )::numeric(24,8);
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);

  v_contract public.customer_contract_rates;
  v_wsr public.wh_service_rate_versions;
  v_wrv public.wh_rate_versions;
  v_wc public.wh_clients;
  v_has_typed boolean := false;
  v_legacy_inv jsonb;

  v_recv_carton bigint;
  v_recv_pallet bigint;
  v_pal_mo bigint;
  v_cbm_mo bigint;
  v_bin_day bigint;
  v_pick_first bigint;
  v_pick_extra bigint;
  v_ret_item bigint;
  v_kit_base bigint;
  v_kit_comp bigint;
  v_min_monthly bigint;
  v_age_replace_thresh integer;

  v_lines jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_assumptions jsonb := jsonb_build_array(format('3PL explicit days_in_month conversion factor = %s', v_days_in_month));
  v_subtotal bigint := 0;
  v_topup bigint := 0;
  v_total bigint := 0;
  v_amt bigint;
  v_lot jsonb;
  v_lot_rec record;
  v_orig_ts timestamptz;
  v_age_days integer;
  v_stay_days integer;
  v_bill_days integer;
  v_free_days integer;
  v_lot_unit text;
  v_lot_qty numeric(24,8);
  v_lot_base_rate numeric(24,8);
  v_lot_base_minor bigint;
  v_lot_age_surcharge bigint;
  v_lot_class_surcharge bigint;
  v_age_tier public.wh_storage_age_tiers;
  v_cls_sur public.wh_storage_class_surcharges;
  v_mat public.wh_material_rate_versions;
  v_elem jsonb;
  v_bound_res jsonb;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_org_id is not null then
    select * into v_wc from public.wh_clients where org_id = v_org_id;
    if v_wc.org_id is not null then
      v_plan_code := coalesce(v_plan_code, v_wc.plan_code);
      v_wh_code := coalesce(v_wh_code, v_wc.preferred_warehouse);
    end if;
  end if;

  select exists (
    select 1 from public.wh_service_rate_versions w
     where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, v_as_of, v_sim_sched)
       and w.currency = v_cur
       and (w.org_id is null or w.org_id = v_org_id)
       and (w.plan_code is null or w.plan_code = v_plan_code)
       and (w.warehouse_code is null or w.warehouse_code = v_wh_code)
  ) into v_has_typed;

  -- Legacy fallback for invoice_preview when NO typed 3PL rates/tiers/contracts exist
  if v_mode = 'invoice_preview' and v_org_id is not null and not v_has_typed
     and not exists (
       select 1 from public.wh_storage_age_tiers t
        where public._pricing_is_row_effective(t.status, t.approved_by, t.effective_from, t.effective_to, v_as_of, v_sim_sched)
          and t.currency = v_cur
          and (t.org_id is null or t.org_id = v_org_id)
          and (t.plan_code is null or t.plan_code = v_plan_code)
          and (t.warehouse_code is null or t.warehouse_code = v_wh_code)
     )
     and not exists (
       select 1 from public.wh_storage_class_surcharges sc
        where public._pricing_is_row_effective(sc.status, sc.approved_by, sc.effective_from, sc.effective_to, v_as_of, v_sim_sched)
          and sc.currency = v_cur
          and (sc.plan_code is null or sc.plan_code = v_plan_code)
          and (sc.warehouse_code is null or sc.warehouse_code = v_wh_code)
     )
     and (public._pricing_resolve_contract_rate(v_org_id, '3pl_storage', v_plan_code, v_wh_code, null, null, '3PL', v_as_of, v_sim_sched)).id is null then
    v_legacy_inv := public.wh_invoice_compute(v_org_id, v_period);
    return jsonb_build_object(
      'ok', true, 'calc_code', 'H', 'calculation_version', 1, 'mode', 'invoice_preview', 'currency', v_cur,
      'period', v_legacy_inv ->> 'period', 'plan', v_legacy_inv ->> 'plan',
      'lines', coalesce(v_legacy_inv -> 'lines', '[]'::jsonb),
      'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', jsonb_build_array('Legacy fallback: wh_invoice_compute'),
      'formula_summary', format('subtotal(%s)+topup(%s)=%s', v_legacy_inv ->> 'subtotal_cents', v_legacy_inv ->> 'topup_cents', v_legacy_inv ->> 'total_cents'),
      'subtotal_minor', (v_legacy_inv ->> 'subtotal_cents')::bigint,
      'topup_minor', (v_legacy_inv ->> 'topup_cents')::bigint,
      'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', (v_legacy_inv ->> 'total_cents')::bigint, 'total_due_later_minor', 0,
      'total_minor', (v_legacy_inv ->> 'total_cents')::bigint,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Resolve 3PL rate schedule (contract -> wh_service_rate_versions -> legacy wh_rate_versions)
  v_contract := public._pricing_resolve_contract_rate(v_org_id, '3pl_storage', v_plan_code, v_wh_code, null, null, '3PL', v_as_of, v_sim_sched);
  if v_has_typed then
    select w.* into v_wsr from public.wh_service_rate_versions w
     where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, v_as_of, v_sim_sched)
       and w.currency = v_cur
       and (w.org_id is null or w.org_id = v_org_id)
       and (w.plan_code is null or w.plan_code = v_plan_code)
       and (w.warehouse_code is null or w.warehouse_code = v_wh_code)
     order by ((w.org_id is not null)::int * 8 + (w.plan_code is not null and w.warehouse_code is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc,
              w.effective_from desc nulls last, w.version desc limit 1;
    v_rate_ids := array_append(v_rate_ids, v_wsr.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'wh_service_rate_versions', 'id', v_wsr.id, 'version', v_wsr.version));
    if v_wsr.rate_status = 'DISABLED' then
      v_blocked := array_append(v_blocked, 'RATE_DISABLED');
    elsif v_wsr.rate_status in ('UNSET', 'QUOTE_REQUIRED') then
      v_requires_quote := true;
      v_blocked := array_append(v_blocked, 'QUOTE_REQUIRED');
    end if;
    v_recv_carton := v_wsr.receiving_per_carton_minor;
    v_recv_pallet := v_wsr.receiving_per_pallet_minor;
    v_pal_mo := v_wsr.storage_per_pallet_month_minor;
    v_cbm_mo := v_wsr.storage_per_cbm_month_minor;
    v_bin_day := v_wsr.storage_per_bin_day_minor;
    v_pick_first := v_wsr.pick_pack_first_minor;
    v_pick_extra := v_wsr.pick_pack_extra_minor;
    v_ret_item := v_wsr.returns_per_item_minor;
    v_kit_base := v_wsr.kitting_order_base_minor;
    v_kit_comp := v_wsr.kitting_per_component_minor;
    v_min_monthly := v_wsr.min_monthly_minor;
    v_age_replace_thresh := v_wsr.ageing_replace_day_threshold;
  else
    select * into v_wrv from public.wh_rate_at(coalesce(v_plan_code, 'standard'), coalesce(v_wh_code, public.default_warehouse_code()), v_as_of);
    if v_wrv.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_wrv.id);
      v_recv_carton := v_wrv.receiving_per_carton_cents;
      v_recv_pallet := v_wrv.receiving_per_pallet_cents;
      v_pal_mo := v_wrv.storage_per_pallet_month_cents;
      v_cbm_mo := v_wrv.storage_per_cbm_month_cents;
      v_bin_day := v_wrv.storage_per_bin_day_cents;
      v_pick_first := v_wrv.pick_pack_first_cents;
      v_pick_extra := v_wrv.pick_pack_extra_cents;
      v_ret_item := v_wrv.returns_per_item_cents;
      v_kit_base := v_wrv.kitting_order_base_cents;
      v_kit_comp := v_wrv.kitting_per_component_cents;
      v_min_monthly := v_wrv.min_monthly_cents;
      v_age_replace_thresh := v_wrv.ageing_replace_day_threshold;
    end if;
  end if;

  if v_contract.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_contract.id);
    if v_contract.rate_status in ('UNSET','QUOTE_REQUIRED') then
      v_requires_quote := true; v_blocked := array_append(v_blocked, 'QUOTE_REQUIRED');
    elsif v_contract.rate_status = 'DISABLED' then
      v_blocked := array_append(v_blocked, 'RATE_DISABLED');
    elsif v_contract.amount_minor is not null then
      if v_contract.unit = 'per_cbm_month' then v_cbm_mo := v_contract.amount_minor;
      elsif v_contract.unit = 'per_pallet_month' then v_pal_mo := v_contract.amount_minor;
      elsif v_contract.unit = 'per_bin_day' then v_bin_day := v_contract.amount_minor;
      end if;
    end if;
    v_min_monthly := coalesce(v_contract.min_monthly_minor, v_min_monthly);
  end if;

  if v_requires_quote or cardinality(v_blocked) > 0 then
    return jsonb_build_object(
      'ok', false, 'calc_code', 'H', 'calculation_version', 1, 'currency', v_cur,
      'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', array_to_string(v_blocked, ','),
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked), 'staff_only_details', '{}'::jsonb
    );
  end if;

  -- 1) Inbound receiving (cartons & pallets)
  if coalesce((p_request ->> 'inbound_cartons')::integer, 0) > 0 then
    if v_recv_carton is null then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'receiving_carton', 'label', 'Receiving per carton', 'status', 'not_set', 'rate_status', 'UNSET', 'display_state', 'QUOTE_REQUIRED', 'amount_minor', null));
    else
      v_amt := (p_request ->> 'inbound_cartons')::bigint * v_recv_carton;
      v_subtotal := v_subtotal + v_amt;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'receiving_carton', 'label', 'Receiving per carton', 'status', 'billable', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_amt, 'USAGE'), 'qty', (p_request ->> 'inbound_cartons')::integer, 'unit_rate_minor', v_recv_carton, 'amount_minor', v_amt));
    end if;
  end if;
  if coalesce((p_request ->> 'inbound_pallets')::integer, 0) > 0 and v_recv_pallet is not null then
    v_amt := (p_request ->> 'inbound_pallets')::bigint * v_recv_pallet;
    v_subtotal := v_subtotal + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'receiving_pallet', 'label', 'Receiving per pallet', 'status', 'billable', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_amt, 'USAGE'), 'qty', (p_request ->> 'inbound_pallets')::integer, 'unit_rate_minor', v_recv_pallet, 'amount_minor', v_amt));
  end if;

  -- 2) Daily occupancy by lot with ORIGINAL lot age + free period + age bands + special storage class
  for v_lot in select value from jsonb_array_elements(coalesce(p_request -> 'lots', '[]'::jsonb)) loop
    v_orig_ts := null;
    if (v_lot ->> 'lot_id') is not null then
      with recursive lineage as (
        select l.id, l.original_lot_id, l.original_received_at, l.created_at, 0 as depth
          from public.wh_lots l
         where l.id = (v_lot ->> 'lot_id')::uuid
        union all
        select p.id, p.original_lot_id, p.original_received_at, p.created_at, g.depth + 1
          from public.wh_lots p
          join lineage g on g.original_lot_id = p.id
         where g.depth < 10
      )
      select coalesce(original_received_at, created_at)
        into v_orig_ts
        from lineage
       order by depth desc
       limit 1;
    end if;
    v_orig_ts := coalesce(v_orig_ts, (v_lot ->> 'original_received_at')::timestamptz, (v_lot ->> 'received_at')::timestamptz, v_as_of);
    v_age_days := coalesce((v_lot ->> 'age_days')::integer, greatest(0, (v_as_of::date - v_orig_ts::date)));
    v_stay_days := greatest(0, coalesce((v_lot ->> 'stay_days')::integer, 1));
    v_free_days := greatest(0, coalesce((v_lot ->> 'free_days')::integer, 0));
    v_bill_days := greatest(0, v_stay_days - v_free_days);
    v_lot_unit := lower(btrim(coalesce(nullif(v_lot ->> 'storage_unit', ''), case when (v_lot ? 'cbm') then 'per_cbm_month' when (v_lot ? 'bins') then 'per_bin_day' else 'per_pallet_month' end)));
    v_lot_qty := coalesce((v_lot ->> 'cbm')::numeric, (v_lot ->> 'pallets')::numeric, (v_lot ->> 'bins')::numeric, 1)::numeric(24,8);

    v_lot_base_rate := case v_lot_unit
      when 'per_cbm_month' then coalesce(v_cbm_mo::numeric(24,8), null)
      when 'per_cbm_day' then case when v_cbm_mo is not null then public.pricing_convert_time_rate(v_cbm_mo, 'per_month', 'per_day', v_days_in_month) else null end
      when 'per_bin_day' then coalesce(v_bin_day::numeric(24,8), null)
      else coalesce(v_pal_mo::numeric(24,8), null)
    end;

    if v_lot_base_rate is null then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'code', 'storage_lot', 'label', 'Storage (' || v_lot_unit || ')', 'status', 'not_set', 'rate_status', 'UNSET', 'display_state', 'QUOTE_REQUIRED',
        'original_lot_age_days', v_age_days, 'amount_minor', null
      ));
      continue;
    end if;

    -- Convert monthly rate to daily if unit is monthly, keeping intermediate precision numeric(24,8)
    if v_lot_unit in ('per_pallet_month', 'per_cbm_month') then
      v_lot_base_minor := public.pricing_round_half_up((v_lot_qty * v_bill_days::numeric * (v_lot_base_rate / v_days_in_month)), v_cur);
    else
      v_lot_base_minor := public.pricing_round_half_up((v_lot_qty * v_bill_days::numeric * v_lot_base_rate), v_cur);
    end if;

    -- Check age band on ORIGINAL lot age
    v_lot_age_surcharge := 0;
    select t.* into v_age_tier
      from public.wh_storage_age_tiers t
     where public._pricing_is_row_effective(t.status, t.approved_by, t.effective_from, t.effective_to, v_as_of, v_sim_sched)
       and t.currency = v_cur
       and t.storage_unit = v_lot_unit
       and (t.warehouse_code is null or t.warehouse_code = v_wh_code)
       and (t.plan_code is null or t.plan_code = v_plan_code)
       and (t.org_id is null or t.org_id = v_org_id)
       and t.min_age_days is not null
       and v_age_days >= t.min_age_days
       and (t.max_age_days is null or v_age_days <= t.max_age_days)
     order by ((t.org_id is not null)::int * 4 + (t.warehouse_code is not null)::int * 2 + (t.plan_code is not null)::int) desc,
              t.min_age_days desc, t.version desc
     limit 1;

    if v_age_tier.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_age_tier.id);
      if v_age_tier.rate_application_mode = 'replace_standard_rate'
         and v_age_days >= coalesce(v_age_tier.day_threshold_replaces_standard, v_age_replace_thresh, 0)
         and v_age_tier.replacement_rate_minor is not null then
        -- Replace standard storage rate cleanly (no double charge!)
        if v_lot_unit in ('per_pallet_month', 'per_cbm_month') then
          v_lot_base_minor := public.pricing_round_half_up((v_lot_qty * v_bill_days::numeric * (v_age_tier.replacement_rate_minor::numeric(24,8) / v_days_in_month)), v_cur);
        else
          v_lot_base_minor := public.pricing_round_half_up((v_lot_qty * v_bill_days::numeric * v_age_tier.replacement_rate_minor::numeric(24,8)), v_cur);
        end if;
      elsif v_age_tier.rate_bp is not null then
        v_lot_age_surcharge := coalesce(public.pricing_apply_bp(v_lot_base_minor, v_age_tier.rate_bp, v_cur), 0);
      elsif v_age_tier.amount_minor is not null then
        v_lot_age_surcharge := public.pricing_round_half_up((v_lot_qty * v_bill_days::numeric * (case when v_lot_unit in ('per_pallet_month','per_cbm_month') then v_age_tier.amount_minor::numeric(24,8) / v_days_in_month else v_age_tier.amount_minor::numeric(24,8) end)), v_cur);
      end if;
    end if;

    -- Special storage class surcharge (DG/climate/etc.)
    v_lot_class_surcharge := 0;
    if coalesce(v_lot ->> 'storage_class', 'general') <> 'general' then
      select sc.* into v_cls_sur
        from public.wh_storage_class_surcharges sc
       where public._pricing_is_row_effective(sc.status, sc.approved_by, sc.effective_from, sc.effective_to, v_as_of, v_sim_sched)
         and sc.currency = v_cur
         and sc.storage_class = (v_lot ->> 'storage_class')
         and (sc.warehouse_code is null or sc.warehouse_code = v_wh_code)
         and (sc.plan_code is null or sc.plan_code = v_plan_code)
       order by ((sc.warehouse_code is not null)::int * 2 + (sc.plan_code is not null)::int) desc, sc.version desc limit 1;
      if v_cls_sur.id is not null then
        v_rate_ids := array_append(v_rate_ids, v_cls_sur.id);
        if v_cls_sur.rate_bp is not null then
          v_lot_class_surcharge := coalesce(public.pricing_apply_bp(v_lot_base_minor, v_cls_sur.rate_bp, v_cur), 0);
        else
          v_lot_class_surcharge := public.pricing_round_half_up(
            v_lot_qty * v_bill_days::numeric * (
              case
                when v_lot_unit = 'per_cbm_day' and v_cls_sur.surcharge_per_cbm_day_minor is not null then v_cls_sur.surcharge_per_cbm_day_minor::numeric(24,8)
                when v_lot_unit = 'per_cbm_month' and v_cls_sur.surcharge_per_cbm_month_minor is not null then v_cls_sur.surcharge_per_cbm_month_minor::numeric(24,8) / v_days_in_month
                when v_cls_sur.surcharge_per_pallet_month_minor is not null then v_cls_sur.surcharge_per_pallet_month_minor::numeric(24,8) / v_days_in_month
                else coalesce(v_cls_sur.amount_minor, 0)::numeric(24,8) / v_days_in_month
              end
            ),
            v_cur
          );
        end if;
      end if;
    end if;

    v_amt := v_lot_base_minor + v_lot_age_surcharge + v_lot_class_surcharge;
    v_subtotal := v_subtotal + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'storage_lot', 'label', format('Storage (%s, age %sd, billable %sd)', v_lot_unit, v_age_days, v_bill_days),
      'status', 'billable', 'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_amt, 'USAGE'),
      'original_lot_age_days', v_age_days, 'billable_days', v_bill_days,
      'base_minor', v_lot_base_minor, 'surcharge_minor', v_lot_age_surcharge + v_lot_class_surcharge,
      'qty', v_lot_qty, 'unit', v_lot_unit, 'amount_minor', v_amt
    ));
  end loop;

  -- 3) Pick & pack (first + extra items)
  if coalesce((p_request ->> 'orders_count')::integer, 0) > 0 and v_pick_first is not null then
    v_amt := (p_request ->> 'orders_count')::bigint * v_pick_first;
    v_subtotal := v_subtotal + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'pick_first', 'label', 'Pick & pack first item', 'status', 'billable', 'rate_status', 'USAGE', 'qty', (p_request ->> 'orders_count')::integer, 'amount_minor', v_amt));
    if greatest(0, coalesce((p_request ->> 'items_count')::integer, 0) - (p_request ->> 'orders_count')::integer) > 0 and v_pick_extra is not null then
      v_amt := (coalesce((p_request ->> 'items_count')::integer, 0) - (p_request ->> 'orders_count')::integer)::bigint * v_pick_extra;
      v_subtotal := v_subtotal + v_amt;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'pick_extra', 'label', 'Pick & pack extra items', 'status', 'billable', 'rate_status', 'USAGE', 'qty', coalesce((p_request ->> 'items_count')::integer, 0) - (p_request ->> 'orders_count')::integer, 'amount_minor', v_amt));
    end if;
  end if;

  -- 4) Returns, Materials, Kitting
  if coalesce((p_request ->> 'returns_count')::integer, 0) > 0 and v_ret_item is not null then
    v_amt := (p_request ->> 'returns_count')::bigint * v_ret_item;
    v_subtotal := v_subtotal + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'returns', 'label', 'Returns handling', 'status', 'billable', 'rate_status', 'USAGE', 'qty', (p_request ->> 'returns_count')::integer, 'amount_minor', v_amt));
  end if;

  for v_elem in select value from jsonb_array_elements(coalesce(p_request -> 'materials', '[]'::jsonb)) loop
    select m.* into v_mat from public.wh_material_rate_versions m
     where public._pricing_is_row_effective(m.status, m.approved_by, m.effective_from, m.effective_to, v_as_of, v_sim_sched)
       and m.currency = v_cur
       and (m.warehouse_code is null or m.warehouse_code = v_wh_code)
       and ((v_elem ->> 'material_id') is null or m.material_id = (v_elem ->> 'material_id')::uuid)
       and ((v_elem ->> 'material_code') is null or m.material_code = (v_elem ->> 'material_code'))
     order by (m.warehouse_code is not null) desc, m.version desc limit 1;
    v_amt := coalesce((v_elem ->> 'qty')::bigint, 1) * coalesce(v_mat.amount_minor, (v_elem ->> 'unit_charge_minor')::bigint, 0);
    if v_mat.id is not null then v_rate_ids := array_append(v_rate_ids, v_mat.id); end if;
    v_subtotal := v_subtotal + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'material', 'label', 'Packaging material', 'status', 'billable', 'rate_status', 'USAGE', 'qty', coalesce((v_elem ->> 'qty')::integer, 1), 'amount_minor', v_amt));
  end loop;

  for v_elem in select value from jsonb_array_elements(coalesce(p_request -> 'kitting_orders', '[]'::jsonb)) loop
    if v_kit_base is not null or v_kit_comp is not null then
      v_amt := coalesce(v_kit_base, 0) + (coalesce((v_elem ->> 'qty_kits')::bigint, 1) * coalesce((v_elem ->> 'component_count')::bigint, 0) * coalesce(v_kit_comp, 0));
      v_subtotal := v_subtotal + v_amt;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('code', 'kitting', 'label', 'Kitting / bundling', 'status', 'billable', 'rate_status', 'USAGE', 'amount_minor', v_amt));
    end if;
  end loop;

  -- 5) Monthly minimum (charge_bound_rules monthly_account or wh_service_rate_versions.min_monthly_minor)
  v_bound_res := public._pricing_apply_bounds(
    v_subtotal, 'monthly_account', v_org_id, '3PL', '3pl_storage', v_wh_code, v_plan_code, null,
    v_cur, v_as_of, v_sim_sched, v_min_monthly, null
  );
  v_topup := coalesce((v_bound_res ->> 'topup_minor')::bigint, 0);
  if v_topup > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'monthly_minimum_topup', 'label', 'Monthly minimum top-up', 'status', 'billable',
      'rate_status', 'FIXED', 'display_state', 'CHARGEABLE', 'base_minor', v_topup, 'qty', 1, 'amount_minor', v_topup
    ));
  end if;
  v_total := v_subtotal + v_topup;

  return jsonb_build_object(
    'ok', true, 'calc_code', 'H', 'calculation_version', 1, 'mode', v_mode, 'currency', v_cur,
    'days_in_month_factor', v_days_in_month,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
    'formula_summary', format('subtotal(%s)+minimum_topup(%s)=%s', v_subtotal, v_topup, v_total),
    'subtotal_minor', v_subtotal, 'topup_minor', v_topup, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_total, 'total_due_later_minor', 0, 'total_minor', v_total,
    'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
  );
end $function$;

revoke all on function public._pricing_calc_h_warehouse(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_h_warehouse(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_i_shipping(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_div text := upper(btrim(coalesce(nullif(p_request ->> 'division_code', ''), 'DS')));
  v_country text := upper(btrim(coalesce(p_request ->> 'country', '')));
  v_postcode text := upper(btrim(coalesce(p_request ->> 'postcode', '')));
  v_method text := lower(btrim(coalesce(nullif(p_request ->> 'method', ''), 'standard')));
  v_fmode text := lower(btrim(coalesce(nullif(p_request ->> 'freight_mode', ''), 'parcel')));
  v_carrier text := nullif(lower(btrim(coalesce(p_request ->> 'carrier_code', ''))), '');
  v_wh_code text := nullif(upper(btrim(coalesce(p_request ->> 'warehouse_code', ''))), '');
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_insured_val bigint := (p_request ->> 'insured_value_minor')::bigint;
  v_duty_dup boolean := coalesce((p_request ->> 'duty_already_included')::boolean, false);
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);
  v_parcels jsonb := p_request -> 'parcels';

  v_srv public.shipping_rate_versions;
  v_rc public.shipping_rate_cards;
  v_rem public.shipping_remote_postcodes;
  v_peak public.shipping_peak_surcharges;
  v_ins public.insurance_rate_versions;
  v_comm public.commercial_rule_versions;
  v_contract public.customer_contract_rates;
  v_has_typed boolean := false;

  v_divisor numeric(10,2);
  v_step_g integer;
  v_max_weight_g integer;
  v_base_minor bigint;
  v_per_step_minor bigint;
  v_fuel_bp integer := 0;
  v_dg_minor bigint := 0;
  v_oversize_minor bigint := 0;
  v_sig_minor bigint := 0;
  v_markup_type text := 'percentage';
  v_markup_bp integer := 0;
  v_markup_fixed bigint := 0;

  v_p jsonb;
  v_p_w_g numeric(24,8);
  v_p_l_cm numeric(24,8);
  v_p_w_cm numeric(24,8);
  v_p_h_cm numeric(24,8);
  v_p_vol_g bigint;
  v_p_raw_g bigint;
  v_p_billed_g integer;
  v_p_count integer := 0;
  v_total_actual_g bigint := 0;
  v_total_vol_g bigint := 0;
  v_total_billed_g integer := 0;
  v_any_dg boolean := coalesce((p_request ->> 'has_battery')::boolean, false)
    or coalesce((p_request ->> 'has_liquid')::boolean, false)
    or coalesce((p_request ->> 'has_magnet')::boolean, false)
    or coalesce((p_request ->> 'has_powder')::boolean, false);
  v_any_oversize boolean := coalesce((p_request ->> 'oversize')::boolean, false);
  v_sig_req boolean := coalesce((p_request ->> 'signature_required')::boolean, false);

  v_carrier_freight bigint := 0;
  v_fuel_minor bigint := 0;
  v_remote_minor bigint := 0;
  v_peak_minor bigint := 0;
  v_extra_surcharges bigint := 0;
  v_carrier_cost_total bigint := 0;
  v_sell_shipping bigint := 0;
  v_ins_minor bigint := 0;
  v_total_minor bigint := 0;
  v_route_valid boolean := true;
  v_requires_quote boolean := false;
  v_blocked text[] := '{}';
  v_rate_ids uuid[] := '{}';
  v_rate_refs jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_assumptions jsonb := jsonb_build_array('Duty & import tax EXCLUDED (never duplicated)');
begin
  perform public.pricing_currency_exponent(v_cur);

  if v_method = 'self_ship' then
    return jsonb_build_object(
      'ok', true, 'calc_code', 'I', 'calculation_version', 1, 'currency', v_cur,
      'fulfilment_mode', 'buyer_collects', 'incoterm', 'FCA', 'route_valid', true,
      'actual_weight_g', 0, 'volumetric_weight_g', 0, 'billed_weight_g', 0, 'parcel_count', 0,
      'rate_version_ids', '[]'::jsonb, 'rate_version_refs', '[]'::jsonb,
      'lines', jsonb_build_array(jsonb_build_object(
        'code', 'self_ship', 'label', 'Customer own collection (self-ship)', 'rate_status', 'FIXED',
        'display_state', 'FREE', 'formula', 'self_ship -> FCA 0 freight, 0 duty', 'base_minor', 0, 'qty', 1, 'amount_minor', 0
      )),
      'inclusions', '[]'::jsonb, 'exclusions', jsonb_build_array(jsonb_build_object('code', 'duty', 'reason', 'EXCLUDED (FCA buyer collects)')),
      'assumptions', v_assumptions, 'formula_summary', 'SELF_SHIP_FCA_ZERO',
      'subtotal_minor', 0, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', 0, 'total_due_later_minor', 0, 'total_minor', 0,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb, 'staff_only_details', '{}'::jsonb
    );
  end if;

  if v_country !~ '^[A-Z]{2}$' then
    return jsonb_build_object(
      'ok', false, 'calc_code', 'I', 'calculation_version', 1, 'currency', v_cur, 'route_valid', false,
      'rate_version_ids', '[]'::jsonb, 'rate_version_refs', '[]'::jsonb,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', 'INVALID_COUNTRY', 'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', false, 'blocked_reasons', jsonb_build_array('INVALID_COUNTRY'), 'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Build parcels array if single parcel passed at top-level
  if v_parcels is null or jsonb_typeof(v_parcels) <> 'array' or jsonb_array_length(v_parcels) = 0 then
    v_parcels := jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'actual_weight_g', coalesce((p_request ->> 'actual_weight_g')::numeric, (p_request ->> 'weight_g')::numeric),
      'weight', (p_request ->> 'weight')::numeric,
      'weight_unit', coalesce(p_request ->> 'weight_unit', 'g'),
      'length', coalesce((p_request ->> 'length_cm')::numeric, (p_request ->> 'length')::numeric),
      'width', coalesce((p_request ->> 'width_cm')::numeric, (p_request ->> 'width')::numeric),
      'height', coalesce((p_request ->> 'height_cm')::numeric, (p_request ->> 'height')::numeric),
      'dim_unit', coalesce(p_request ->> 'dim_unit', 'cm'),
      'has_battery', v_any_dg,
      'oversize', v_any_oversize,
      'signature_required', v_sig_req
    )));
    if coalesce((p_request ->> 'parcel_count')::integer, 1) > 1 then
      for i in 2..(p_request ->> 'parcel_count')::integer loop
        v_parcels := v_parcels || jsonb_build_array(v_parcels -> 0);
      end loop;
    end if;
  end if;

  -- Check typed shipping_rate_versions first
  select s.* into v_srv
    from public.shipping_rate_versions s
   where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, v_as_of, v_sim_sched)
     and s.currency = v_cur
     and (s.country is null or s.country = v_country)
     and (s.method is null or s.method = v_method)
     and (s.freight_mode is null or s.freight_mode = v_fmode)
     and (s.division_code is null or s.division_code in (v_div, 'ALL'))
     and (v_carrier is null or lower(btrim(coalesce(s.carrier_code, ''))) = v_carrier)
     and (s.warehouse_code is null or s.warehouse_code = v_wh_code)
   order by ((s.division_code = v_div)::int * 8 + (s.country is not null)::int * 4 + (s.method is not null)::int * 2 + (s.carrier_code is not null)::int) desc,
            s.effective_from desc nulls last, s.version desc
   limit 1;

  if v_srv.id is not null then
    v_has_typed := true;
    v_rate_ids := array_append(v_rate_ids, v_srv.id);
    v_rate_refs := v_rate_refs || jsonb_build_array(jsonb_build_object('table', 'shipping_rate_versions', 'id', v_srv.id, 'version', v_srv.version));
    if v_srv.rate_status = 'DISABLED' then
      v_route_valid := false;
      v_blocked := array_append(v_blocked, 'RATE_DISABLED');
    elsif v_srv.rate_status in ('UNSET', 'QUOTE_REQUIRED') then
      v_requires_quote := true;
      v_blocked := array_append(v_blocked, 'QUOTE_REQUIRED');
    else
      v_divisor := coalesce(v_srv.volumetric_divisor, 5000);
      v_step_g := coalesce(v_srv.step_g, 100);
      v_max_weight_g := v_srv.max_weight_g;
      v_base_minor := coalesce(v_srv.amount_minor, 0);
      v_per_step_minor := coalesce(v_srv.per_step_minor, 0);
      v_fuel_bp := coalesce(v_srv.fuel_surcharge_bp, 0);
      v_dg_minor := coalesce(v_srv.dg_surcharge_minor, 0);
      v_oversize_minor := coalesce(v_srv.oversize_surcharge_minor, 0);
      v_sig_minor := coalesce(v_srv.signature_fee_minor, 0);
      v_markup_type := coalesce(v_srv.freight_markup_type, 'percentage');
      v_markup_bp := coalesce(v_srv.freight_markup_bp, 0);
      v_markup_fixed := coalesce(v_srv.freight_markup_fixed_minor, 0);
    end if;
  else
    -- Legacy fallback: shipping_rate_cards
    select rc.* into v_rc
      from public.shipping_rate_cards rc
     where rc.active = true
       and rc.country = v_country
       and rc.method = v_method
       and (v_carrier is null or lower(btrim(rc.carrier_code)) = v_carrier)
     order by rc.base_cents asc, rc.created_at desc
     limit 1;

    if v_rc.id is null then
      v_route_valid := false;
      v_blocked := array_append(v_blocked, 'NO_VALID_ROUTE');
    else
      v_assumptions := v_assumptions || jsonb_build_array('Legacy fallback: shipping_rate_cards');
      v_divisor := coalesce(v_rc.volumetric_divisor, 5000);
      v_step_g := greatest(1, coalesce(v_rc.step_g, 100));
      v_max_weight_g := v_rc.max_weight_g;
      v_base_minor := v_rc.base_cents;
      v_per_step_minor := v_rc.per_100g_cents;
      v_fuel_bp := coalesce(v_rc.fuel_surcharge_bp, 0);
      v_dg_minor := coalesce(v_rc.dg_surcharge_cents, 0);
      v_oversize_minor := coalesce(v_rc.oversize_surcharge_cents, 0);
      v_sig_minor := coalesce(v_rc.signature_fee_cents, 0);
      v_rate_ids := array_append(v_rate_ids, v_rc.id);
    end if;
  end if;

  if not v_route_valid or v_requires_quote then
    return jsonb_build_object(
      'ok', false, 'calc_code', 'I', 'calculation_version', 1, 'currency', v_cur, 'route_valid', v_route_valid,
      'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', array_to_string(v_blocked, ','),
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', v_requires_quote, 'blocked_reasons', to_jsonb(v_blocked), 'staff_only_details', '{}'::jsonb
    );
  end if;

  -- Multi-parcel weight, volumetric & per-service step rounding
  for v_p in select value from jsonb_array_elements(v_parcels) loop
    v_p_count := v_p_count + 1;
    v_p_w_g := public.pricing_convert_weight(
      coalesce((v_p ->> 'actual_weight_g')::numeric, (v_p ->> 'weight')::numeric, 0),
      case when (v_p ? 'actual_weight_g') then 'g' else coalesce(v_p ->> 'weight_unit', 'g') end,
      'g'
    );
    if v_p_w_g <= 0 then
      v_route_valid := false;
      v_blocked := array_append(v_blocked, 'WEIGHT_SIZE_MISSING');
      continue;
    end if;

    v_p_l_cm := public.pricing_convert_length((v_p ->> 'length')::numeric, coalesce(v_p ->> 'dim_unit', 'cm'), 'cm');
    v_p_w_cm := public.pricing_convert_length((v_p ->> 'width')::numeric, coalesce(v_p ->> 'dim_unit', 'cm'), 'cm');
    v_p_h_cm := public.pricing_convert_length((v_p ->> 'height')::numeric, coalesce(v_p ->> 'dim_unit', 'cm'), 'cm');
    if v_p_l_cm is not null and v_p_w_cm is not null and v_p_h_cm is not null and v_p_l_cm > 0 and v_p_w_cm > 0 and v_p_h_cm > 0 then
      v_p_vol_g := ceil((v_p_l_cm * v_p_w_cm * v_p_h_cm / v_divisor) * 1000.0)::bigint;
    else
      v_p_vol_g := 0;
    end if;

    v_p_raw_g := greatest(ceil(v_p_w_g)::bigint, v_p_vol_g);
    v_p_billed_g := (ceil(v_p_raw_g::numeric / v_step_g::numeric)::integer * v_step_g);

    if v_max_weight_g is not null and v_p_billed_g > v_max_weight_g then
      v_route_valid := false;
      v_blocked := array_append(v_blocked, 'MAX_WEIGHT_EXCEEDED');
    end if;

    if v_rc.id is not null then
      if (coalesce((v_p ->> 'has_battery')::boolean, false) and not v_rc.allows_battery)
         or (coalesce((v_p ->> 'has_liquid')::boolean, false) and not v_rc.allows_liquid)
         or (coalesce((v_p ->> 'has_magnet')::boolean, false) and not v_rc.allows_magnet)
         or (coalesce((v_p ->> 'has_powder')::boolean, false) and not v_rc.allows_powder) then
        v_route_valid := false;
        v_blocked := array_append(v_blocked, 'RESTRICTED_ITEM');
      end if;
    end if;

    v_total_actual_g := v_total_actual_g + ceil(v_p_w_g)::bigint;
    v_total_vol_g := v_total_vol_g + v_p_vol_g;
    v_total_billed_g := v_total_billed_g + v_p_billed_g;

    v_carrier_freight := v_carrier_freight + v_base_minor + ((v_p_billed_g / v_step_g)::bigint * v_per_step_minor);
    if coalesce((v_p ->> 'has_battery')::boolean, false) or coalesce((v_p ->> 'has_liquid')::boolean, false)
       or coalesce((v_p ->> 'has_magnet')::boolean, false) or coalesce((v_p ->> 'has_powder')::boolean, false) then
      v_any_dg := true;
    end if;
    if coalesce((v_p ->> 'oversize')::boolean, false) then v_any_oversize := true; end if;
    if coalesce((v_p ->> 'signature_required')::boolean, false) then v_sig_req := true; end if;
  end loop;

  if not v_route_valid then
    return jsonb_build_object(
      'ok', false, 'calc_code', 'I', 'calculation_version', 1, 'currency', v_cur, 'route_valid', false,
      'actual_weight_g', v_total_actual_g, 'volumetric_weight_g', v_total_vol_g, 'billed_weight_g', v_total_billed_g, 'parcel_count', v_p_count,
      'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb, 'assumptions', v_assumptions,
      'formula_summary', array_to_string(v_blocked, ','),
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', false, 'blocked_reasons', to_jsonb(v_blocked), 'staff_only_details', '{}'::jsonb
    );
  end if;

  v_fuel_minor := coalesce(public.pricing_apply_bp(v_carrier_freight, v_fuel_bp, v_cur), 0);

  -- Remote postcode surcharge
  if v_postcode <> '' then
    select rp.* into v_rem
      from public.shipping_remote_postcodes rp
     where public._pricing_is_row_effective(rp.status, rp.approved_by, rp.effective_from, rp.effective_to, v_as_of, v_sim_sched)
       and rp.currency = v_cur
       and (rp.country is null or rp.country = v_country)
       and (rp.carrier_code is null or coalesce(v_carrier, nullif(lower(btrim(coalesce(v_srv.carrier_code, v_rc.carrier_code, ''))), '')) is null or lower(btrim(rp.carrier_code)) = coalesce(v_carrier, nullif(lower(btrim(coalesce(v_srv.carrier_code, v_rc.carrier_code, ''))), '')))
       and (
         (rp.postcode_prefix is not null and v_postcode like rp.postcode_prefix || '%')
         or (rp.postcode_from is not null and rp.postcode_to is not null and v_postcode >= rp.postcode_from and v_postcode <= rp.postcode_to)
       )
     order by length(coalesce(rp.postcode_prefix, '')) desc, rp.version desc
     limit 1;
    if v_rem.id is not null then
      v_remote_minor := coalesce(v_rem.amount_minor, 0);
      v_rate_ids := array_append(v_rate_ids, v_rem.id);
    end if;
  end if;

  -- Peak surcharge
  select pk.* into v_peak
    from public.shipping_peak_surcharges pk
   where public._pricing_is_row_effective(pk.status, pk.approved_by, pk.effective_from, pk.effective_to, v_as_of, v_sim_sched)
     and pk.currency = v_cur
     and (pk.country is null or pk.country = v_country)
     and (pk.method is null or pk.method = v_method)
     and (pk.freight_mode is null or pk.freight_mode = v_fmode)
     and (pk.division_code is null or pk.division_code in (v_div, 'ALL'))
     and (pk.carrier_code is null or coalesce(v_carrier, nullif(lower(btrim(coalesce(v_srv.carrier_code, v_rc.carrier_code, ''))), '')) is null or lower(btrim(pk.carrier_code)) = coalesce(v_carrier, nullif(lower(btrim(coalesce(v_srv.carrier_code, v_rc.carrier_code, ''))), '')))
   order by ((pk.country is not null)::int + (pk.method is not null)::int) desc, pk.effective_from desc nulls last, pk.version desc
   limit 1;
  if v_peak.id is not null then
    v_rate_ids := array_append(v_rate_ids, v_peak.id);
    if v_peak.rate_status = 'PERCENTAGE' then
      v_peak_minor := coalesce(public.pricing_apply_bp(v_carrier_freight, v_peak.rate_bp, v_cur), 0);
    elsif v_peak.unit = 'per_kg' then
      v_peak_minor := public.pricing_round_half_up(public.pricing_convert_weight(v_total_billed_g, 'g', 'kg') * coalesce(v_peak.amount_minor, 0), v_cur);
    else
      v_peak_minor := coalesce(v_peak.amount_minor, 0) * v_p_count::bigint;
    end if;
  end if;

  if v_any_dg then v_extra_surcharges := v_extra_surcharges + v_dg_minor; end if;
  if v_any_oversize then v_extra_surcharges := v_extra_surcharges + v_oversize_minor; end if;
  if v_sig_req then v_extra_surcharges := v_extra_surcharges + v_sig_minor; end if;

  v_carrier_cost_total := v_carrier_freight + v_fuel_minor + v_remote_minor + v_peak_minor + v_extra_surcharges;

  -- Division markup from commercial_rule_versions if not already on shipping_rate_versions
  select cr.* into v_comm
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_cur
   order by (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc limit 1;
  if not v_has_typed and v_comm.id is not null then
    v_markup_bp := coalesce(
      case v_div
        when 'DS' then v_comm.ds_shipping_markup_bp
        when 'TK' then v_comm.shipping_tk_markup_bp
        when '3PL' then v_comm.shipping_3pl_markup_bp
        else v_comm.shipping_b2b_markup_bp
      end,
      0
    );
    v_markup_fixed := coalesce(
      case v_div
        when 'DS' then v_comm.ds_shipping_markup_fixed_minor
        when 'TK' then v_comm.shipping_tk_markup_fixed_minor
        when '3PL' then v_comm.shipping_3pl_markup_fixed_minor
        else v_comm.shipping_b2b_markup_fixed_minor
      end,
      0
    );
  end if;

  v_sell_shipping := v_carrier_cost_total + coalesce(public.pricing_apply_bp(v_carrier_cost_total, v_markup_bp, v_cur), 0) + v_markup_fixed;

  -- Insurance
  if v_insured_val is not null and v_insured_val > 0 then
    select ir.* into v_ins
      from public.insurance_rate_versions ir
     where public._pricing_is_row_effective(ir.status, ir.approved_by, ir.effective_from, ir.effective_to, v_as_of, v_sim_sched)
       and ir.currency = v_cur
       and ir.insurance_scope in ('all', case when v_div = 'DS' then 'dropship' when v_div = 'TK' then 'turnkey' when v_div = '3PL' then '3pl' else 'freight' end)
       and (ir.country is null or ir.country = v_country)
       and (ir.freight_mode is null or ir.freight_mode = v_fmode)
     order by (ir.insurance_scope <> 'all')::int desc, (ir.country is not null)::int desc, ir.version desc limit 1;
    if v_ins.id is not null and v_ins.rate_status not in ('UNSET','DISABLED','QUOTE_REQUIRED') then
      v_ins_minor := greatest(
        coalesce(v_ins.min_premium_minor, 0),
        coalesce(public.pricing_apply_bp(least(v_insured_val, coalesce(v_ins.max_coverage_minor, v_insured_val)), v_ins.rate_bp, v_cur), 0)
      );
      v_rate_ids := array_append(v_rate_ids, v_ins.id);
    end if;
  end if;

  v_total_minor := v_sell_shipping + v_ins_minor;
  v_lines := jsonb_build_array(jsonb_build_object(
    'code', 'shipping_freight', 'label', 'Shipping & freight (' || v_method || ')',
    'rate_status', 'USAGE', 'display_state', public.pricing_classify(v_sell_shipping, 'USAGE'),
    'formula', format('billed=%sg (%s parcels, step=%sg, div=%s)', v_total_billed_g, v_p_count, v_step_g, v_divisor),
    'base_minor', v_sell_shipping - (v_remote_minor + v_peak_minor + v_extra_surcharges),
    'qty', v_p_count, 'unit', 'per_step_g',
    'surcharge_minor', v_remote_minor + v_peak_minor + v_extra_surcharges,
    'discount_minor', 0, 'tax_minor', 0, 'due_now_minor', v_sell_shipping, 'due_later_minor', 0, 'amount_minor', v_sell_shipping
  ));
  if v_ins_minor > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'shipping_insurance', 'label', 'Cargo insurance', 'rate_status', 'PERCENTAGE',
      'display_state', public.pricing_classify(v_ins_minor, 'PERCENTAGE'),
      'base_minor', v_ins_minor, 'qty', 1, 'amount_minor', v_ins_minor
    ));
  end if;

  return jsonb_build_object(
    'ok', true, 'calc_code', 'I', 'calculation_version', 1, 'currency', v_cur, 'route_valid', true,
    'country', v_country, 'shipping_method', v_method, 'freight_mode', v_fmode,
    'actual_weight_g', v_total_actual_g, 'volumetric_weight_g', v_total_vol_g, 'billed_weight_g', v_total_billed_g,
    'step_g', v_step_g, 'volumetric_divisor', v_divisor, 'parcel_count', v_p_count,
    'fuel_surcharge_bp', v_fuel_bp, 'remote_surcharge_minor', v_remote_minor, 'peak_surcharge_minor', v_peak_minor,
    'dg_oversize_sig_minor', v_extra_surcharges, 'insurance_minor', v_ins_minor,
    'duty_status', 'EXCLUDED', 'duty_duplicated', false,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', v_rate_refs,
    'lines', v_lines, 'inclusions', '[]'::jsonb,
    'exclusions', jsonb_build_array(jsonb_build_object('code', 'duty', 'reason', case when v_duty_dup then 'Duty already included externally; never duplicated' else 'Duty & import tax excluded (M308/309)' end)),
    'assumptions', v_assumptions,
    'formula_summary', format('billed=%sg, step=%sg, parcels=%s, total=%s', v_total_billed_g, v_step_g, v_p_count, v_total_minor),
    'subtotal_minor', v_total_minor - (v_remote_minor + v_peak_minor + v_extra_surcharges),
    'discount_minor', 0, 'surcharge_minor', v_remote_minor + v_peak_minor + v_extra_surcharges, 'tax_minor', 0,
    'total_due_now_minor', v_total_minor, 'total_due_later_minor', 0, 'total_minor', v_total_minor,
    'requires_quote', false, 'blocked_reasons', '[]'::jsonb,
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'carrier_cost_minor', v_carrier_cost_total,
      'carrier_code', coalesce(v_srv.carrier_code, v_rc.carrier_code),
      'carrier_service_code', coalesce(v_srv.carrier_service_code, v_rc.carrier_service_code),
      'markup_bp', v_markup_bp,
      'markup_fixed_minor', v_markup_fixed,
      'rate_card_id', v_rc.id
    )) else '{}'::jsonb end
  );
end $function$;

revoke all on function public._pricing_calc_i_shipping(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_i_shipping(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_j_ads_finance(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid := nullif(btrim(coalesce(p_request ->> 'org_id', '')), '')::uuid;
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'mode', ''), 'full')));
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_to_cur text := upper(btrim(coalesce(nullif(p_request ->> 'to_currency', ''), v_cur)));
  v_as_of timestamptz := coalesce((p_request ->> 'as_of')::timestamptz, now());
  v_sim_sched boolean := coalesce((p_request ->> 'simulate_scheduled')::boolean, false);
  v_country text := nullif(upper(btrim(coalesce(p_request ->> 'country', ''))), '');
  v_pm text := nullif(lower(btrim(coalesce(p_request ->> 'payment_method', ''))), '');
  v_partner_id uuid := nullif(btrim(coalesce(p_request ->> 'partner_id', '')), '')::uuid;

  v_apv public.ad_placement_versions;
  v_fx public.fx_rate_entries;
  v_pcv public.processor_cost_versions;
  v_prv public.partner_rule_versions;
  v_comm public.commercial_rule_versions;

  v_max_cpc bigint := (p_request ->> 'max_cpc_minor')::bigint;
  v_daily_budget bigint := (p_request ->> 'daily_budget_minor')::bigint;
  v_valid_clicks integer := greatest(0, coalesce((p_request ->> 'valid_clicks')::integer, 0));
  v_spent_today bigint := greatest(0::bigint, coalesce((p_request ->> 'spent_today_minor')::bigint, 0));
  v_ad_charge bigint := 0;

  v_base_amt bigint := (p_request ->> 'base_minor')::bigint;
  v_fx_rate numeric(24,8) := (p_request ->> 'exchange_rate')::numeric(24,8);
  v_fx_spread_bp integer := 0;
  v_fx_conv_minor bigint := null;
  v_fx_spread_minor bigint := 0;
  v_provider_cost bigint := 0;
  v_surcharge_minor bigint := 0;
  v_partner_payout bigint := null;
  v_refundable_minor bigint := greatest(0::bigint, coalesce((p_request ->> 'paid_minor')::bigint, 0) - coalesce((p_request ->> 'already_refunded_minor')::bigint, 0) - coalesce((p_request ->> 'pending_refund_minor')::bigint, 0));

  v_lines jsonb := '[]'::jsonb;
  v_internal_lines jsonb := '[]'::jsonb;
  v_rate_ids uuid[] := '{}';
  v_blocked text[] := '{}';
  v_total bigint := 0;
  v_staff_only boolean := v_mode in ('partner_payout', 'provider_cost');
begin
  perform public.pricing_currency_exponent(v_cur);
  perform public.pricing_currency_exponent(v_to_cur);

  if v_staff_only and not p_can_see_costs then
    return jsonb_build_object('ok', false, 'calc_code', 'J', 'staff_only_calc', true, 'blocked_reasons', jsonb_build_array('FORBIDDEN'));
  end if;

  select cr.* into v_comm from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, v_as_of, v_sim_sched)
     and cr.currency = v_cur order by (cr.scope_key = 'default') desc, cr.version desc limit 1;

  -- 1) Ads clicks & budget cap
  if v_mode in ('ad_budget', 'full') and (p_request ? 'placement_code' or p_request ? 'valid_clicks') then
    select ap.* into v_apv from public.ad_placement_versions ap
     where public._pricing_is_row_effective(ap.status, ap.approved_by, ap.effective_from, ap.effective_to, v_as_of, v_sim_sched)
       and ap.currency = v_cur
       and (ap.placement_code is null or ap.placement_code = (p_request ->> 'placement_code'))
       and (ap.country is null or ap.country = v_country)
     order by ((ap.placement_code is not null)::int * 2 + (ap.country is not null)::int) desc, ap.version desc limit 1;
    if v_apv.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_apv.id);
      if v_apv.rate_status = 'DISABLED' then
        v_blocked := array_append(v_blocked, 'RATE_DISABLED');
      end if;
      if v_max_cpc is not null and ((v_apv.min_cpc_minor is not null and v_max_cpc < v_apv.min_cpc_minor) or (v_apv.max_cpc_minor is not null and v_max_cpc > v_apv.max_cpc_minor)) then
        v_blocked := array_append(v_blocked, 'CPC_OUT_OF_BOUNDS');
      end if;
      if v_daily_budget is not null and ((v_apv.min_daily_budget_minor is not null and v_daily_budget < v_apv.min_daily_budget_minor) or (v_apv.max_daily_budget_minor is not null and v_daily_budget > v_apv.max_daily_budget_minor)) then
        v_blocked := array_append(v_blocked, 'DAILY_BUDGET_OUT_OF_BOUNDS');
      end if;
      v_max_cpc := coalesce(v_max_cpc, v_apv.min_cpc_minor, v_apv.amount_minor, 0);
    end if;
    v_ad_charge := least(v_valid_clicks::bigint * coalesce(v_max_cpc, 0), greatest(0::bigint, coalesce(v_daily_budget, v_valid_clicks::bigint * coalesce(v_max_cpc, 0)) - v_spent_today));
    v_total := v_total + v_ad_charge;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'ad_clicks', 'label', 'Valid ad clicks (budget capped)', 'rate_status', 'USAGE',
      'display_state', public.pricing_classify(v_ad_charge, 'USAGE'), 'base_minor', v_ad_charge, 'qty', v_valid_clicks, 'amount_minor', v_ad_charge
    ));
  end if;

  -- 2) FX Conversion + Spread (spread kept internal to staff)
  if v_mode in ('fx_conversion', 'full') and v_base_amt is not null and v_cur <> v_to_cur then
    select fx.* into v_fx from public.fx_rate_entries fx
     where public._pricing_is_row_effective(fx.status, fx.approved_by, fx.effective_from, fx.effective_to, v_as_of, v_sim_sched)
       and fx.base_currency = v_cur and fx.quote_currency = v_to_cur
     order by fx.effective_from desc nulls last, fx.version desc limit 1;
    if v_fx.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_fx.id);
      v_fx_rate := coalesce(v_fx_rate, v_fx.exchange_rate);
      v_fx_spread_bp := coalesce(v_fx.rate_bp, v_comm.fx_spread_bp, 0);
    else
      v_fx_spread_bp := coalesce(v_comm.fx_spread_bp, 0);
    end if;
    if v_fx_rate is not null and v_fx_rate > 0 then
      v_fx_conv_minor := public.pricing_round_half_up(public.pricing_convert_minor_intermediate(v_base_amt, v_cur, v_to_cur, v_fx_rate), v_to_cur);
      v_fx_spread_minor := coalesce(public.pricing_apply_bp(v_fx_conv_minor, v_fx_spread_bp, v_to_cur), 0);
    else
      v_fx_conv_minor := public.convert_amount(v_base_amt, v_cur, v_to_cur, null);
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'code', 'fx_conversion', 'label', format('FX %s -> %s', v_cur, v_to_cur), 'rate_status', 'FIXED',
      'amount_minor', v_fx_conv_minor + v_fx_spread_minor
    ));
  end if;

  -- 3) Processor Cost (INTERNAL_COST) vs Customer Surcharge
  if v_mode in ('provider_checkout', 'provider_cost', 'full') and v_base_amt is not null and (p_request ? 'provider_code') then
    select pc.* into v_pcv from public.processor_cost_versions pc
     where public._pricing_is_row_effective(pc.status, pc.approved_by, pc.effective_from, pc.effective_to, v_as_of, v_sim_sched)
       and pc.rate_status not in ('UNSET', 'DISABLED', 'QUOTE_REQUIRED')
       and pc.currency = v_cur and pc.provider_code = lower(p_request ->> 'provider_code')
       and (pc.payment_method is null or pc.payment_method = v_pm)
       and (pc.country is null or pc.country = v_country)
     order by ((pc.payment_method is not null)::int * 2 + (pc.country is not null)::int) desc, pc.effective_from desc nulls last, pc.version desc limit 1;
    if v_pcv.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_pcv.id);
      if v_pcv.fee_direction = 'customer_surcharge' and v_pcv.rate_status <> 'INTERNAL_COST' then
        v_surcharge_minor := coalesce(public.pricing_apply_bp(v_base_amt, v_pcv.rate_bp, v_cur), 0) + coalesce(v_pcv.amount_minor, 0);
        v_total := v_total + v_surcharge_minor;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'code', 'checkout_surcharge', 'label', 'Payment processing surcharge', 'rate_status', 'PERCENTAGE',
          'amount_minor', v_surcharge_minor
        ));
      else
        v_provider_cost := coalesce(public.pricing_apply_bp(v_base_amt, v_pcv.rate_bp, v_cur), 0) + coalesce(v_pcv.fixed_cost_minor, v_pcv.amount_minor, 0);
        v_internal_lines := v_internal_lines || jsonb_build_array(jsonb_build_object(
          'code', 'processor_cost', 'rate_status', 'INTERNAL_COST', 'provider_cost_minor', v_provider_cost
        ));
      end if;
    end if;
  end if;

  -- 4) Partner Payout (staff-only)
  if p_can_see_costs and (p_request ? 'partner_id' or v_mode = 'partner_payout') then
    select pr.* into v_prv from public.partner_rule_versions pr
     where public._pricing_is_row_effective(pr.status, pr.approved_by, pr.effective_from, pr.effective_to, v_as_of, v_sim_sched)
       and pr.rate_status not in ('UNSET', 'DISABLED', 'QUOTE_REQUIRED')
       and pr.currency = v_cur
       and (pr.partner_id is null or pr.partner_id = v_partner_id)
     order by (pr.partner_id is not null) desc, pr.version desc limit 1;
    if v_prv.id is not null then
      v_rate_ids := array_append(v_rate_ids, v_prv.id);
      if v_prv.duration_months is null or coalesce((p_request ->> 'months_active')::integer, 1) <= v_prv.duration_months then
        v_partner_payout := case v_prv.rule_kind
          when 'fixed_per_merchant' then coalesce(v_prv.amount_minor, 0)
          when 'percent_of_gmv' then coalesce(public.pricing_apply_bp(coalesce((p_request ->> 'gmv_minor')::bigint, 0), v_prv.rate_bp, v_cur), 0)
          else coalesce(public.pricing_apply_bp(coalesce((p_request ->> 'merchant_plan_fee_minor')::bigint, 0), v_prv.rate_bp, v_cur), 0)
        end;
        if v_prv.clawback_on_refund and coalesce((p_request ->> 'refunded_minor')::bigint, 0) > 0 then
          v_partner_payout := greatest(0::bigint, v_partner_payout - coalesce(public.pricing_apply_bp((p_request ->> 'refunded_minor')::bigint, v_prv.rate_bp, v_cur), 0));
        end if;
      else
        v_partner_payout := 0;
      end if;
      v_internal_lines := v_internal_lines || jsonb_build_array(jsonb_build_object(
        'code', 'partner_payout', 'rate_status', 'INTERNAL_COST', 'partner_payout_minor', v_partner_payout
      ));
    end if;
  end if;

  return jsonb_build_object(
    'ok', cardinality(v_blocked) = 0, 'calc_code', 'J', 'calculation_version', 1, 'mode', v_mode, 'currency', v_cur,
    'fx_converted_minor', v_fx_conv_minor, 'surcharge_minor', v_surcharge_minor,
    'refundable_balance_minor', v_refundable_minor,
    'rate_version_ids', v_rate_ids, 'rate_version_refs', '[]'::jsonb,
    'lines', v_lines, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
    'assumptions', jsonb_build_array('Processor costs, FX spreads, and partner payouts are strictly isolated to staff_only_details'),
    'formula_summary', format('mode=%s, total=%s, refundable=%s', v_mode, v_total, v_refundable_minor),
    'subtotal_minor', v_total, 'discount_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_total, 'total_due_later_minor', 0, 'total_minor', v_total,
    'requires_quote', false, 'blocked_reasons', to_jsonb(v_blocked),
    'staff_only_calc', v_staff_only,
    'staff_only_details', case when p_can_see_costs then jsonb_strip_nulls(jsonb_build_object(
      'internal_lines', v_internal_lines,
      'provider_cost_minor', v_provider_cost,
      'fx_spread_bp', v_fx_spread_bp,
      'fx_spread_minor', v_fx_spread_minor,
      'partner_payout_minor', v_partner_payout
    )) else '{}'::jsonb end
  );
end $function$;

revoke all on function public._pricing_calc_j_ads_finance(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_j_ads_finance(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public._pricing_calc_k_profitability(p_request jsonb, p_can_see_costs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_mode text := lower(btrim(coalesce(nullif(p_request ->> 'mode', ''), 'estimated')));
  v_cur text := upper(btrim(coalesce(nullif(p_request ->> 'currency', ''), 'USD')));
  v_rev bigint := (p_request ->> 'revenue_minor')::bigint;
  v_goods_basis text := lower(btrim(coalesce(nullif(p_request ->> 'goods_cost_basis', ''), 'stock_purchases')));
  v_goods_cost bigint := (p_request ->> 'goods_cost_minor')::bigint;
  v_ship_cost bigint := (p_request ->> 'carrier_cost_minor')::bigint;
  v_wh_cost bigint := coalesce((p_request ->> 'warehouse_cost_minor')::bigint, 0);
  v_proc_cost bigint := coalesce((p_request ->> 'processor_fee_minor')::bigint, 0);
  v_bank_cost bigint := coalesce((p_request ->> 'bank_fee_minor')::bigint, 0);
  v_partner_cost bigint := coalesce((p_request ->> 'partner_commission_minor')::bigint, 0);
  v_refunds bigint := coalesce((p_request ->> 'refund_minor')::bigint, 0);
  v_fixed_opex bigint := (p_request ->> 'fixed_opex_minor')::bigint;

  v_unknown_reasons text[] := '{}';
  v_unknown_count integer := 0;
  v_profit_status text := 'known';
  v_gross_profit bigint := null;
  v_var_costs bigint := null;
  v_contribution bigint := null;
  v_contrib_bp integer := null;
  v_op_profit bigint := null;
  v_break_even bigint := null;
  v_oe_nulls integer := 0;
  v_oe_sum bigint := 0;
  v_ds_gaps integer := 0;
  v_cc jsonb;
begin
  if not p_can_see_costs then
    return jsonb_build_object('ok', false, 'calc_code', 'K', 'staff_only_calc', true, 'blocked_reasons', jsonb_build_array('FORBIDDEN'));
  end if;
  perform public.pricing_currency_exponent(v_cur);

  if v_mode = 'department_report' then
    v_cc := public.cc_report((p_request ->> 'from_date')::date, (p_request ->> 'to_date')::date);
    v_ds_gaps := coalesce((v_cc ->> 'goods_cost_gaps')::integer, 0);
    if v_ds_gaps > 0 then
      v_unknown_count := v_unknown_count + v_ds_gaps;
      v_unknown_reasons := array_append(v_unknown_reasons, 'DS_ORDER_COSTS_MISSING_OR_MIXED');
    end if;
    if to_regclass('public.operating_expenses') is not null then
      execute $oe$
        select count(*) filter (where amount_minor is null)::int, coalesce(sum(amount_minor), 0)::bigint
          from public.operating_expenses
         where status = 'active'
           and approved_by is not null
           and (effective_from is null or effective_from <= now())
           and (effective_to is null or effective_to > now())
      $oe$ into v_oe_nulls, v_oe_sum;
      if v_oe_nulls > 0 then
        v_unknown_count := v_unknown_count + v_oe_nulls;
        v_unknown_reasons := array_append(v_unknown_reasons, 'OPERATING_EXPENSES_UNSET');
      else
        v_fixed_opex := coalesce(v_fixed_opex, v_oe_sum);
      end if;
    elsif v_fixed_opex is null then
      v_unknown_count := v_unknown_count + 1;
      v_unknown_reasons := array_append(v_unknown_reasons, 'OPERATING_EXPENSES_UNCONFIGURED');
    end if;
    return jsonb_build_object(
      'ok', true, 'calc_code', 'K', 'calculation_version', 1, 'mode', 'department_report', 'currency', v_cur,
      'staff_only_calc', true,
      'profit_status', case when v_unknown_count > 0 then 'unknown' else 'known' end,
      'unknown_cost_count', v_unknown_count,
      'unknown_reasons', to_jsonb(v_unknown_reasons),
      'cc_report', v_cc,
      'fixed_opex_minor', case when v_unknown_count = 0 then v_fixed_opex else null end,
      'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
      'assumptions', jsonb_build_array('Unknown-cost fail-safe: missing/mixed COGS or NULL opex yields profit_status=unknown, never false profit'),
      'formula_summary', case when v_unknown_count > 0 then 'UNKNOWN_COST' else 'DEPARTMENT_REPORT_KNOWN' end,
      'subtotal_minor', null, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
      'total_due_now_minor', null, 'total_due_later_minor', null, 'total_minor', null,
      'requires_quote', false, 'blocked_reasons', '[]'::jsonb,
      'staff_only_details', jsonb_build_object('cc_report', v_cc, 'profit_status', case when v_unknown_count > 0 then 'unknown' else 'known' end)
    );
  end if;

  if v_rev is null then
    v_unknown_count := v_unknown_count + 1;
    v_unknown_reasons := array_append(v_unknown_reasons, 'REVENUE_UNKNOWN');
  end if;
  if v_goods_basis in ('none', 'mixed') or (v_goods_basis <> 'no_goods' and v_goods_cost is null) then
    v_unknown_count := v_unknown_count + 1;
    v_unknown_reasons := array_append(v_unknown_reasons, 'GOODS_COST_UNKNOWN');
  end if;
  if coalesce((p_request ->> 'has_shipping')::boolean, false) and v_ship_cost is null then
    v_unknown_count := v_unknown_count + 1;
    v_unknown_reasons := array_append(v_unknown_reasons, 'CARRIER_COST_UNKNOWN');
  end if;

  if v_unknown_count > 0 then
    v_profit_status := 'unknown';
  else
    v_profit_status := case when v_mode = 'estimated' or v_goods_basis = 'supplier_cost' then 'estimated' else 'known' end;
    v_gross_profit := v_rev - coalesce(v_goods_cost, 0);
    v_var_costs := coalesce(v_goods_cost, 0) + coalesce(v_ship_cost, 0) + v_wh_cost + v_proc_cost + v_bank_cost + v_partner_cost + v_refunds;
    v_contribution := v_rev - v_var_costs;
    if v_rev > 0 then
      v_contrib_bp := public.pricing_round_half_up((v_contribution::numeric(24,8) * 10000.0) / v_rev::numeric(24,8), v_cur)::integer;
    end if;
    if v_fixed_opex is not null then
      v_op_profit := v_contribution - v_fixed_opex;
      if coalesce(v_contrib_bp, 0) > 0 then
        v_break_even := public.pricing_round_half_up((v_fixed_opex::numeric(24,8) * 10000.0) / v_contrib_bp::numeric(24,8), v_cur);
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true, 'calc_code', 'K', 'calculation_version', 1, 'mode', v_mode, 'currency', v_cur,
    'staff_only_calc', true,
    'profit_status', v_profit_status,
    'unknown_cost_count', v_unknown_count,
    'unknown_reasons', to_jsonb(v_unknown_reasons),
    'revenue_minor', v_rev,
    'gross_profit_minor', v_gross_profit,
    'direct_variable_costs_minor', v_var_costs,
    'contribution_minor', v_contribution,
    'contribution_margin_bp', v_contrib_bp,
    'operating_profit_minor', v_op_profit,
    'break_even_sales_minor', v_break_even,
    'lines', '[]'::jsonb, 'inclusions', '[]'::jsonb, 'exclusions', '[]'::jsonb,
    'assumptions', jsonb_build_array('Unknown cost never defaults to 0; profit_status=unknown prevents false profit'),
    'formula_summary', format('profit_status=%s, rev=%s, var_cost=%s, contrib=%s', v_profit_status, v_rev, v_var_costs, v_contribution),
    'subtotal_minor', v_rev, 'discount_minor', 0, 'surcharge_minor', 0, 'tax_minor', 0,
    'total_due_now_minor', v_rev, 'total_due_later_minor', 0, 'total_minor', v_rev,
    'requires_quote', false, 'blocked_reasons', '[]'::jsonb,
    'staff_only_details', jsonb_strip_nulls(jsonb_build_object(
      'profit_status', v_profit_status,
      'goods_cost_minor', v_goods_cost,
      'carrier_cost_minor', v_ship_cost,
      'direct_variable_costs_minor', v_var_costs,
      'gross_profit_minor', v_gross_profit,
      'contribution_minor', v_contribution,
      'operating_profit_minor', v_op_profit,
      'fixed_opex_minor', v_fixed_opex
    ))
  );
end $function$;

revoke all on function public._pricing_calc_k_profitability(jsonb,boolean) from public, anon, authenticated;
grant execute on function public._pricing_calc_k_profitability(jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public.core_submit_rfq(p_org uuid, p_actor uuid, p_title text, p_quantity integer, p_details text, p_product uuid, p_destination_country text, p_destination_city text, p_target_price_minor bigint, p_incoterm text, p_idem text, p_source text DEFAULT NULL::text, p_needed_by date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cur text := current_platform_currency();
  v_idem text := nullif(btrim(coalesce(p_idem, '')), '');
  v_raw_fee bigint;
  v_fee bigint;
  v_pricing_status text;
  v_paid_via text;
  v_billing_mode text := null;
  v_trial_consumed boolean := false;
  v_credit_consumed integer := 0;
  v_id uuid;
  v_unit text;
  v_ev_key text;
  v_be_id uuid;
  v_pay_res jsonb;
  v_trial public.rfq_trial_usage;
  v_allow public.org_service_allowances;
  v_cred public.rfq_credit_balances;
  v_has_rate boolean := false;
  v_was_configured boolean := false;
  v_calc jsonb;
  v_plan_code text;
  v_country text := nullif(upper(btrim(coalesce(p_destination_country, ''))), '');
begin
  if p_org is null or not exists(select 1 from organizations where id = p_org and archived_at is null) then raise exception 'NO_ORG'; end if;

  if v_idem is not null then
    perform pg_advisory_xact_lock(hashtext('rfq_idem:' || p_org::text || ':' || v_idem));
    select id into v_id from public.rfqs where org_id = p_org and idempotency_key = v_idem;
    if v_id is not null then
      insert into public.idempotency_hits(scope, key, original_trace_id, detail)
        select 'submit_rfq', v_idem, trace_id, jsonb_build_object('rfq_id', id) from public.rfqs where id = v_id;
      return v_id;
    end if;
  end if;

  if p_quantity is null or p_quantity <= 0 then raise exception 'INVALID_QUANTITY'; end if;
  if p_needed_by is not null and p_needed_by < (now() at time zone 'Etc/GMT+12')::date then
    raise exception 'NEEDED_BY_PAST';
  end if;
  if p_product is not null and not exists(select 1 from products where id = p_product and status = 'live' and archived_at is null) then
    raise exception 'NOT_FOUND: product';
  end if;
  select unit into v_unit from products where id = p_product;

  select * into v_trial from public.rfq_trial_usage where org_id = p_org for update;
  v_allow := public._refresh_org_service_allowance(p_org, 'rfq', now());
  select * into v_cred from public.rfq_credit_balances where org_id = p_org for update;

  v_plan_code := public._pricing_org_active_plan(p_org);

  v_has_rate := (
    (public._pricing_resolve_contract_rate(p_org, 'rfq', v_plan_code, null, v_country, p_product, 'SRC', now(), false)).id is not null
    or exists (
      select 1 from public.service_rate_versions s
       where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
         and s.service_code = 'rfq'
         and s.currency = v_cur
         and (s.plan_code is null or s.plan_code = v_plan_code)
         and (s.country is null or s.country = v_country)
         and s.warehouse_code is null
         and (s.division_code is null or s.division_code = 'SRC')
         and s.rfq_tier is null
         and s.location_tier is null
         and s.certificate_scope is null
         and s.media_scope is null
    )
  );
  v_was_configured := (
    (v_trial.org_id is not null and v_trial.review_status in ('clear', 'cleared_by_staff') and v_trial.allowance_granted is not null)
    or (v_allow.id is not null and v_allow.allowance_limit is not null)
    or (v_cred.org_id is not null)
  );

  if v_trial.org_id is not null
     and v_trial.review_status in ('clear', 'cleared_by_staff')
     and v_trial.allowance_granted is not null
     and v_trial.used_count < v_trial.allowance_granted then
    update public.rfq_trial_usage set used_count = used_count + 1, updated_at = now() where org_id = p_org;
    v_fee := 0;
    v_pricing_status := 'FREE';
    v_paid_via := 'trial';
    v_billing_mode := 'trial';
    v_trial_consumed := true;
  elsif v_allow.id is not null
        and v_allow.allowance_limit is not null
        and v_allow.used_count < v_allow.allowance_limit then
    update public.org_service_allowances set used_count = used_count + 1, updated_at = now() where id = v_allow.id;
    v_fee := 0;
    v_pricing_status := 'FREE';
    v_paid_via := 'allowance';
    v_billing_mode := 'trial';
    v_trial_consumed := true;
  elsif v_cred.org_id is not null and v_cred.credits_remaining > 0 then
    update public.rfq_credit_balances set credits_remaining = credits_remaining - 1, updated_at = now() where org_id = p_org;
    v_fee := 0;
    v_pricing_status := 'FREE';
    v_paid_via := 'credit';
    v_billing_mode := 'credit';
    v_credit_consumed := 1;
  elsif v_has_rate then
    v_calc := public._pricing_calc_b_rfq_sample(
      jsonb_strip_nulls(jsonb_build_object(
        'org_id', p_org, 'request_kind', 'rfq', 'currency', v_cur, 'country', v_country, 'plan_code', v_plan_code, 'division_code', 'SRC'
      )),
      true
    );
    if 'RATE_DISABLED' = any(coalesce((select array_agg(x) from jsonb_array_elements_text(v_calc -> 'blocked_reasons') x), '{}')) then
      raise exception 'SERVICE_INACTIVE';
    end if;
    v_billing_mode := v_calc ->> 'billing_mode';
    if v_calc ->> 'pricing_status' = 'QUOTE_REQUIRED' then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
    elsif v_calc ->> 'pricing_status' = 'FREE' then
      v_fee := 0;
      v_pricing_status := 'FREE';
      v_paid_via := case when v_billing_mode in ('trial', 'credit') then v_billing_mode else 'free' end;
    else
      v_fee := (v_calc ->> 'total_minor')::bigint;
      v_pricing_status := 'PRICED';
      v_paid_via := case when public.setting_bool('wallet_enabled') then 'wallet' else 'invoice' end;
    end if;
  else
    -- Legacy fallback (byte-identical when typed rates / allowances / credits are unconfigured)
    v_raw_fee := public.current_service_price('rfq', v_cur);
    if v_raw_fee is null then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
      v_billing_mode := case when v_was_configured then 'quote_required' else null end;
    elsif v_raw_fee = 0 then
      v_fee := 0;
      v_pricing_status := 'FREE';
      v_paid_via := 'free';
      v_billing_mode := case when v_was_configured then 'free' else null end;
    else
      v_fee := v_raw_fee;
      v_pricing_status := 'PRICED';
      v_paid_via := case when public.setting_bool('wallet_enabled') then 'wallet' else 'invoice' end;
      v_billing_mode := case when v_was_configured then 'fee' else null end;
    end if;
  end if;

  insert into public.rfqs(
    org_id, product_id, title, details, quantity, unit, destination_country, destination_city,
    target_price_cents, incoterm, needed_by, status, fee_minor, currency, expires_at,
    created_by, category_id, idempotency_key, pricing_status, paid_via,
    billing_mode, trial_consumed, credit_consumed
  )
  values (
    p_org, p_product, p_title, p_details, p_quantity, coalesce(v_unit, 'pcs'), p_destination_country, p_destination_city,
    p_target_price_minor, p_incoterm, p_needed_by, 'submitted', v_fee, v_cur, now() + interval '14 days',
    p_actor, (select category_id from products where id = p_product), v_idem, v_pricing_status, v_paid_via,
    v_billing_mode, v_trial_consumed, v_credit_consumed
  )
  returning id into v_id;

  v_ev_key := 'rfq:' || coalesce(p_org::text || ':' || v_idem, v_id::text);

  if v_pricing_status = 'QUOTE_REQUIRED' then
    v_be_id := public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, 'rfq', null, 'quote', 'rfq', v_id, 'RFQ quote required', 'rfq_fees', division_id_of('SRC')
    );
    perform public.staff_notify(
      null, 'operations', 'pricing.quote_required',
      'RFQ submitted without set rate (Quote required)',
      'RFQ ' || p_title || ' accepted as QUOTE_REQUIRED because the rfq service price is unset.',
      '/office/rfqs/' || v_id::text, 'rfq', v_id::text, 'quote-req:rfq:' || v_id::text
    );
  elsif v_pricing_status = 'FREE' then
    v_pay_res := public.pay_event(
      v_ev_key, p_org, v_cur, 'rfq', 0, 'explicit', 'rfq', v_id,
      case v_paid_via when 'trial' then 'RFQ fee (Trial)' when 'allowance' then 'RFQ fee (Allowance)' when 'credit' then 'RFQ fee (Credit)' else 'RFQ fee (Free)' end,
      'usage', 'rfq_fees', division_id_of('SRC')
    );
    v_be_id := nullif(v_pay_res ->> 'event_id', '')::uuid;
  elsif v_paid_via = 'wallet' then
    v_pay_res := public.pay_event(
      v_ev_key, p_org, v_cur, 'rfq', v_fee, 'explicit', 'rfq', v_id, 'RFQ fee', 'usage', 'rfq_fees', division_id_of('SRC')
    );
    v_be_id := nullif(v_pay_res ->> 'event_id', '')::uuid;
  else
    v_be_id := public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, 'rfq', v_fee, 'usage', 'rfq', v_id, 'RFQ fee (awaiting invoice)', 'rfq_fees', division_id_of('SRC')
    );
  end if;

  if v_be_id is not null then
    update public.rfqs set billable_event_id = v_be_id where id = v_id;
  end if;

  if v_trial_consumed and v_paid_via = 'trial' then
    insert into public.rfq_trial_history (org_id, event_type, ref_type, ref_id, detail, actor_id)
    values (p_org, 'consumed', 'rfq', v_id::text, jsonb_build_object('billable_event_id', v_be_id), p_actor);
  elsif v_credit_consumed > 0 then
    insert into public.rfq_credit_ledger (org_id, delta, reason, ref_type, ref_id, billable_event_id, created_by)
    values (p_org, -v_credit_consumed, 'RFQ submitted', 'rfq', v_id::text, v_be_id, p_actor);
  end if;

  -- Claim 01/50 overlap key so the same RFQ cannot also be charged under dropship_request
  perform public.claim_charge_event_key(
    public.canonical_overlap_charge_key('01/50', v_id::text, null),
    '01/50', p_org, 'rfq', 'rfq', v_id::text, v_be_id
  );

  perform log_status('rfq', v_id, null, 'submitted', p_source);
  perform emit_event('rfq.submitted', 'rfq', v_id, jsonb_build_object('org_id', p_org, 'pricing_status', v_pricing_status, 'billing_mode', v_billing_mode, 'source', coalesce(p_source,'web')));
  return v_id;
end $function$;

revoke all on function public.core_submit_rfq(uuid,uuid,text,integer,text,uuid,text,text,bigint,text,text,text,date) from public, anon, authenticated;
grant execute on function public.core_submit_rfq(uuid,uuid,text,integer,text,uuid,text,text,bigint,text,text,text,date) to service_role;

CREATE OR REPLACE FUNCTION public.core_request_service(p_org uuid, p_actor uuid, p_service text, p_details jsonb, p_product uuid, p_idem text, p_source text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cur text := current_platform_currency();
  v_idem text := nullif(btrim(coalesce(p_idem, '')), '');
  v_raw_fee bigint;
  v_fee bigint;
  v_id uuid;
  v_wallet boolean := setting_bool('wallet_enabled');
  v_status service_request_status;
  v_paid_via text;
  v_pricing_status text;
  v_date_raw text;
  v_date_val date;
  v_ev_key text;
  v_div uuid;
  v_has_typed boolean := false;
  v_calc jsonb;
  v_allowance_hit boolean := false;
  v_plan_code text;
  v_div_code text := public.division_code_for_service(p_service);
  v_wh_code text := nullif(upper(btrim(coalesce(p_details ->> 'warehouse_code', ''))), '');
  v_country text := nullif(upper(btrim(coalesce(p_details ->> 'country', ''))), '');
begin
  if p_org is null or not exists(select 1 from organizations where id = p_org and archived_at is null) then raise exception 'NO_ORG'; end if;
  if v_idem is not null then
    perform pg_advisory_xact_lock(hashtext('svc_idem:' || p_org::text || ':' || v_idem));
    select id into v_id from service_requests where org_id = p_org and idempotency_key = v_idem;
    if v_id is not null then
      insert into idempotency_hits(scope, key, original_trace_id, detail)
        select 'request_service', v_idem, trace_id, jsonb_build_object('service_request_id', id) from service_requests where id = v_id;
      return v_id;
    end if;
  end if;
  if not exists(select 1 from services where code = p_service and active) then raise exception 'SERVICE_INACTIVE'; end if;
  for v_date_raw in
    select nullif(btrim(p_details ->> k), '')
      from unnest(array['inspection_date', 'audit_date']) k
  loop
    if v_date_raw is not null then
      if v_date_raw !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'INVALID_DATE'; end if;
      begin v_date_val := v_date_raw::date; exception when others then raise exception 'INVALID_DATE'; end;
      if v_date_val < (now() at time zone 'Etc/GMT+12')::date then raise exception 'NEEDED_BY_PAST'; end if;
    end if;
  end loop;

  v_plan_code := public._pricing_org_active_plan(p_org);

  v_has_typed := (
    (public._pricing_resolve_contract_rate(p_org, p_service, v_plan_code, v_wh_code, v_country, p_product, v_div_code, now(), false)).id is not null
    or exists (
      select 1 from public.service_rate_versions s
       where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
         and s.service_code = p_service
         and s.currency = v_cur
         and (s.plan_code is null or s.plan_code = v_plan_code)
         and (s.warehouse_code is null or s.warehouse_code = v_wh_code)
         and (s.country is null or s.country = v_country)
         and (s.division_code is null or s.division_code = v_div_code)
         and s.rfq_tier is null
         and s.location_tier is null
         and s.certificate_scope is null
         and s.media_scope is null
    )
    or exists (
      select 1 from public.org_service_allowances a
       where a.org_id = p_org and a.service_code = p_service and a.allowance_limit is not null and a.used_count < a.allowance_limit
         and (a.allowance_period_end is null or a.allowance_period_end > now())
    )
  );

  if v_has_typed then
    v_calc := public._pricing_evaluate_charge_event(
      jsonb_strip_nulls(jsonb_build_object(
        'org_id', p_org, 'service_code', p_service, 'product_id', p_product,
        'plan_code', v_plan_code, 'warehouse_code', v_wh_code, 'country', v_country, 'division_code', v_div_code,
        'currency', v_cur, 'qty', 1
      )),
      true
    );
    if 'RATE_DISABLED' = any(coalesce((select array_agg(x) from jsonb_array_elements_text(v_calc -> 'blocked_reasons') x), '{}')) then
      raise exception 'SERVICE_INACTIVE';
    end if;
    if coalesce((v_calc ->> 'requires_quote')::boolean, false) then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
      v_status := 'requested';
    else
      v_fee := coalesce((v_calc ->> 'total_minor')::bigint, 0);
      if v_fee = 0 then
        v_pricing_status := 'FREE';
        v_paid_via := 'free';
        v_status := 'paid';
        v_allowance_hit := exists (
          select 1 from jsonb_array_elements(coalesce(v_calc -> 'inclusions', '[]'::jsonb)) inc
           where inc ->> 'reason' = 'org_service_allowance'
        );
      else
        v_pricing_status := 'PRICED';
        if v_wallet then
          v_paid_via := 'wallet';
          v_status := 'paid';
        else
          v_paid_via := 'invoice';
          v_status := 'requested';
        end if;
      end if;
    end if;
  else
    -- Byte-identical legacy path
    v_raw_fee := public.current_service_price(p_service, v_cur);
    if v_raw_fee is null then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
      v_status := 'requested';
    elsif v_raw_fee = 0 then
      v_fee := 0;
      v_pricing_status := 'FREE';
      v_paid_via := 'free';
      v_status := 'paid';
    else
      v_fee := v_raw_fee;
      v_pricing_status := 'PRICED';
      if v_wallet then
        v_paid_via := 'wallet';
        v_status := 'paid';
      else
        v_paid_via := 'invoice';
        v_status := 'requested';
      end if;
    end if;
  end if;

  insert into service_requests(
    org_id, service_code, product_id, details, fee_minor, currency, fx_rate_id,
    paid_via, pricing_status, status, created_by, idempotency_key
  )
  values (
    p_org, p_service, p_product, coalesce(p_details,'{}'), v_fee, v_cur, current_fx_rate_id(),
    v_paid_via, v_pricing_status, v_status, p_actor, v_idem
  )
  returning id, division_id into v_id, v_div;

  v_ev_key := 'svc:' || coalesce(p_org::text || ':' || v_idem, v_id::text);

  if v_pricing_status = 'QUOTE_REQUIRED' then
    perform public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, p_service, null, 'quote', 'service_request', v_id, 'Service quote required · ' || p_service, 'service_fees', v_div
    );
    perform public.staff_notify(
      null, 'operations', 'pricing.quote_required',
      'Service request needs pricing quote (' || p_service || ')',
      'Service request accepted as QUOTE_REQUIRED because the service price is unset.',
      '/office/services?f=open&r=' || v_id::text, 'service_request', v_id::text, 'quote-req:sr:' || v_id::text
    );
  elsif v_pricing_status = 'FREE' then
    if v_allowance_hit then
      update public.org_service_allowances set used_count = used_count + 1, updated_at = now()
       where org_id = p_org and service_code = p_service and allowance_limit is not null and used_count < allowance_limit;
    end if;
    perform public.pay_event(
      v_ev_key, p_org, v_cur, p_service, 0, 'explicit', 'service_request', v_id, 'Service fee (Free) · ' || p_service, 'usage', 'service_fees', v_div
    );
  elsif v_paid_via = 'wallet' then
    perform public.pay_event(
      v_ev_key, p_org, v_cur, p_service, v_fee, 'explicit', 'service_request', v_id, 'Service fee · ' || p_service, 'usage', 'service_fees', v_div
    );
  else
    perform public.record_pending_billable_event(
      v_ev_key, p_org, v_cur, p_service, v_fee, 'usage', 'service_request', v_id, 'Service fee (awaiting invoice) · ' || p_service, 'service_fees', v_div
    );
  end if;

  perform log_status('service_request', v_id, null, v_status::text, p_source);
  perform emit_event('service_request.' || v_status, 'service_request', v_id, jsonb_build_object('org_id', p_org, 'service', p_service, 'pricing_status', v_pricing_status, 'source', coalesce(p_source,'web')));
  return v_id;
end $function$;

revoke all on function public.core_request_service(uuid,uuid,text,jsonb,uuid,text,text) from public, anon, authenticated;
grant execute on function public.core_request_service(uuid,uuid,text,jsonb,uuid,text,text) to service_role;

CREATE OR REPLACE FUNCTION public.create_dropship_product_request(p_title text, p_product_link text DEFAULT NULL::text, p_category text DEFAULT NULL::text, p_target_landed_cents bigint DEFAULT NULL::bigint, p_monthly_volume_band text DEFAULT NULL::text, p_ship_to_countries text[] DEFAULT '{}'::text[], p_wants_brand boolean DEFAULT false, p_notes text DEFAULT NULL::text, p_images text[] DEFAULT '{}'::text[], p_idem text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_title text := btrim(coalesce(p_title, ''));
  v_link text := nullif(btrim(coalesce(p_product_link, '')), '');
  v_cat text := nullif(btrim(coalesce(p_category, '')), '');
  v_band text := nullif(btrim(coalesce(p_monthly_volume_band, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_idem text := nullif(btrim(coalesce(p_idem, '')), '');
  v_rfq_idem text;
  v_countries text[];
  v_main_country text;
  v_qty integer;
  v_raw_fee bigint;
  v_fee bigint;
  v_pricing_status text;
  v_paid_via text;
  v_billing_mode text := null;
  v_trial_consumed boolean := false;
  v_credit_consumed integer := 0;
  v_details text;
  v_rfq public.rfqs;
  v_ev_key text;
  v_be_id uuid;
  v_pay_res jsonb;
  v_trial public.rfq_trial_usage;
  v_allow public.org_service_allowances;
  v_cred public.rfq_credit_balances;
  v_has_rate boolean := false;
  v_was_configured boolean := false;
  v_calc jsonb;
  v_plan_code text;
begin
  v_org := public.assert_dropship_new_activity();

  v_rfq_idem := case when v_idem is null then null else 'ds_req:' || v_idem end;
  if v_rfq_idem is not null then
    perform pg_advisory_xact_lock(hashtext('ds_req_idem:' || v_org::text || ':' || v_idem));
    select r.* into v_rfq
      from public.rfqs r
      join public.dropship_product_requests dpr on dpr.rfq_id = r.id
     where r.org_id = v_org and r.idempotency_key = v_rfq_idem
     limit 1;
    if v_rfq.id is not null then
      return jsonb_build_object(
        'ok', true,
        'idempotent', true,
        'rfq_id', v_rfq.id,
        'rfq_code', v_rfq.code,
        'fee_cents', v_rfq.fee_minor,
        'pricing_status', v_rfq.pricing_status,
        'billing_mode', v_rfq.billing_mode
      );
    end if;
  end if;

  if length(v_title) < 2 or length(v_title) > 160 then
    raise exception 'INVALID_TITLE: Enter a product name between 2 and 160 characters.';
  end if;

  if v_link is not null and v_link !~* '^https?://' then
    raise exception 'INVALID_LINK: Product link must start with https:// or http://';
  end if;

  select coalesce(array_agg(distinct upper(btrim(c)) order by upper(btrim(c))), '{}'::text[])
    into v_countries
    from unnest(coalesce(p_ship_to_countries, '{}'::text[])) c
   where upper(btrim(c)) ~ '^[A-Z]{2}$';

  if coalesce(array_length(v_countries, 1), 0) = 0 then
    raise exception 'COUNTRY_REQUIRED: Choose at least one destination country.';
  end if;
  v_main_country := v_countries[1];

  v_qty := case v_band
    when 'Under 50' then 25
    when '50 to 200' then 100
    when '200 to 1,000' then 500
    when 'More than 1,000' then 1000
    else 50
  end;

  select * into v_trial from public.rfq_trial_usage where org_id = v_org for update;
  v_allow := public._refresh_org_service_allowance(v_org, 'dropship_request', now());
  if v_allow.id is null then
    v_allow := public._refresh_org_service_allowance(v_org, 'rfq', now());
  end if;
  select * into v_cred from public.rfq_credit_balances where org_id = v_org for update;

  v_plan_code := public._pricing_org_active_plan(v_org);

  v_has_rate := (
    (public._pricing_resolve_contract_rate(v_org, 'dropship_request', v_plan_code, null, v_main_country, null, 'SRC', now(), false)).id is not null
    or exists (
      select 1 from public.service_rate_versions s
       where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
         and s.service_code = 'dropship_request'
         and s.currency = 'USD'
         and (s.plan_code is null or s.plan_code = v_plan_code)
         and (s.country is null or s.country = v_main_country)
         and s.warehouse_code is null
         and (s.division_code is null or s.division_code in ('SRC', 'DS'))
         and s.rfq_tier is null
         and s.location_tier is null
         and s.certificate_scope is null
         and s.media_scope is null
    )
  );
  v_was_configured := (
    (v_trial.org_id is not null and v_trial.review_status in ('clear', 'cleared_by_staff') and v_trial.allowance_granted is not null)
    or (v_allow.id is not null and v_allow.allowance_limit is not null)
    or (v_cred.org_id is not null)
  );

  if v_trial.org_id is not null
     and v_trial.review_status in ('clear', 'cleared_by_staff')
     and v_trial.allowance_granted is not null
     and v_trial.used_count < v_trial.allowance_granted then
    update public.rfq_trial_usage set used_count = used_count + 1, updated_at = now() where org_id = v_org;
    v_fee := 0;
    v_pricing_status := 'FREE';
    v_paid_via := 'trial';
    v_billing_mode := 'trial';
    v_trial_consumed := true;
  elsif v_allow.id is not null
        and v_allow.allowance_limit is not null
        and v_allow.used_count < v_allow.allowance_limit then
    update public.org_service_allowances set used_count = used_count + 1, updated_at = now() where id = v_allow.id;
    v_fee := 0;
    v_pricing_status := 'FREE';
    v_paid_via := 'allowance';
    v_billing_mode := 'trial';
    v_trial_consumed := true;
  elsif v_cred.org_id is not null and v_cred.credits_remaining > 0 then
    update public.rfq_credit_balances set credits_remaining = credits_remaining - 1, updated_at = now() where org_id = v_org;
    v_fee := 0;
    v_pricing_status := 'FREE';
    v_paid_via := 'credit';
    v_billing_mode := 'credit';
    v_credit_consumed := 1;
  elsif v_has_rate then
    v_calc := public._pricing_calc_b_rfq_sample(
      jsonb_strip_nulls(jsonb_build_object(
        'org_id', v_org, 'request_kind', 'dropship_request', 'currency', 'USD', 'country', v_main_country, 'plan_code', v_plan_code, 'division_code', 'SRC'
      )),
      true
    );
    if 'RATE_DISABLED' = any(coalesce((select array_agg(x) from jsonb_array_elements_text(v_calc -> 'blocked_reasons') x), '{}')) then
      raise exception 'SERVICE_INACTIVE';
    end if;
    v_billing_mode := v_calc ->> 'billing_mode';
    if v_calc ->> 'pricing_status' = 'QUOTE_REQUIRED' then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
    elsif v_calc ->> 'pricing_status' = 'FREE' then
      v_fee := 0;
      v_pricing_status := 'FREE';
      v_paid_via := case when v_billing_mode in ('trial', 'credit') then v_billing_mode else 'free' end;
    else
      v_fee := (v_calc ->> 'total_minor')::bigint;
      v_pricing_status := 'PRICED';
      v_paid_via := case when public.setting_bool('wallet_enabled') then 'wallet' else 'invoice' end;
    end if;
  else
    v_raw_fee := public.current_service_price('dropship_request', 'USD');
    if v_raw_fee is null then
      v_fee := 0;
      v_pricing_status := 'QUOTE_REQUIRED';
      v_paid_via := 'quote_required';
      v_billing_mode := case when v_was_configured then 'quote_required' else null end;
    elsif v_raw_fee = 0 then
      v_fee := 0;
      v_pricing_status := 'FREE';
      v_paid_via := 'free';
      v_billing_mode := case when v_was_configured then 'free' else null end;
    else
      v_fee := v_raw_fee;
      v_pricing_status := 'PRICED';
      v_paid_via := case when public.setting_bool('wallet_enabled') then 'wallet' else 'invoice' end;
      v_billing_mode := case when v_was_configured then 'fee' else null end;
    end if;
  end if;

  if v_fee > 0 then
    perform public.assert_org_kyc_verified(v_org, 'submit paid Dropship product requests');
  end if;

  v_details := array_to_string(
    array_remove(array[
      '[Dropship product request]',
      case when v_cat is not null then 'Category: ' || v_cat end,
      case when v_link is not null then 'Reference link: ' || v_link end,
      case when v_band is not null then 'Expected orders/month: ' || v_band end,
      'Ship to: ' || array_to_string(v_countries, ', '),
      case when coalesce(p_wants_brand, false) then 'Branding requested: Make My Brand (logo & packaging)' end,
      v_notes
    ], null),
    E'\n'
  );

  insert into public.rfqs (
    org_id, title, details, quantity, unit, destination_country, target_price_cents,
    incoterm, status, fee_minor, currency, expires_at, created_by, division_id,
    idempotency_key, pricing_status, paid_via, billing_mode, trial_consumed, credit_consumed
  ) values (
    v_org, v_title, v_details, v_qty, 'pcs', v_main_country,
    case when p_target_landed_cents is not null and p_target_landed_cents >= 0 then p_target_landed_cents else null end,
    'DDP', 'submitted', v_fee, 'USD', now() + interval '14 days', v_uid, division_id_of('SRC'),
    v_rfq_idem, v_pricing_status, v_paid_via, v_billing_mode, v_trial_consumed, v_credit_consumed
  )
  returning * into v_rfq;

  insert into public.dropship_product_requests (
    rfq_id, org_id, product_link, category_label, monthly_volume_band, ship_to_countries, wants_brand, images
  ) values (
    v_rfq.id, v_org, v_link, v_cat, v_band, v_countries, coalesce(p_wants_brand, false), coalesce(p_images, '{}'::text[])
  );

  v_ev_key := 'ds_req:' || coalesce(v_org::text || ':' || v_idem, v_rfq.id::text);

  if v_pricing_status = 'QUOTE_REQUIRED' then
    v_be_id := public.record_pending_billable_event(
      v_ev_key, v_org, 'USD', 'dropship_request', null, 'quote', 'rfq', v_rfq.id, 'Dropship product request quote required', 'dropship_request_fees', division_id_of('SRC')
    );
    perform public.staff_notify(
      null, 'operations', 'pricing.quote_required',
      'Dropship product request needs pricing quote',
      'Dropship product request ' || v_title || ' accepted as QUOTE_REQUIRED because dropship_request price is unset.',
      '/office/rfqs/' || v_rfq.id::text, 'rfq', v_rfq.id::text, 'quote-req:ds-req:' || v_rfq.id::text
    );
  elsif v_pricing_status = 'FREE' then
    v_pay_res := public.pay_event(
      v_ev_key, v_org, 'USD', 'dropship_request', 0, 'explicit', 'rfq', v_rfq.id,
      case v_paid_via when 'trial' then 'Dropship product request fee (Trial)' when 'allowance' then 'Dropship product request fee (Allowance)' when 'credit' then 'Dropship product request fee (Credit)' else 'Dropship product request fee (Free)' end,
      'usage', 'dropship_request_fees', division_id_of('SRC')
    );
    v_be_id := nullif(v_pay_res ->> 'event_id', '')::uuid;
  elsif v_paid_via = 'wallet' then
    v_pay_res := public.pay_event(
      v_ev_key, v_org, 'USD', 'dropship_request', v_fee, 'explicit', 'rfq', v_rfq.id, 'Dropship product request fee', 'usage', 'dropship_request_fees', division_id_of('SRC')
    );
    v_be_id := nullif(v_pay_res ->> 'event_id', '')::uuid;
  else
    v_be_id := public.record_pending_billable_event(
      v_ev_key, v_org, 'USD', 'dropship_request', v_fee, 'usage', 'rfq', v_rfq.id, 'Dropship product request fee (awaiting invoice)', 'dropship_request_fees', division_id_of('SRC')
    );
  end if;

  if v_be_id is not null then
    update public.rfqs set billable_event_id = v_be_id where id = v_rfq.id;
  end if;

  if v_trial_consumed and v_paid_via = 'trial' then
    insert into public.rfq_trial_history (org_id, event_type, ref_type, ref_id, detail, actor_id)
    values (v_org, 'consumed', 'rfq', v_rfq.id::text, jsonb_build_object('billable_event_id', v_be_id), v_uid);
  elsif v_credit_consumed > 0 then
    insert into public.rfq_credit_ledger (org_id, delta, reason, ref_type, ref_id, billable_event_id, created_by)
    values (v_org, -v_credit_consumed, 'Dropship product request submitted', 'rfq', v_rfq.id::text, v_be_id, v_uid);
  end if;

  perform public.claim_charge_event_key(
    public.canonical_overlap_charge_key('01/50', v_rfq.id::text, null),
    '01/50', v_org, 'dropship_request', 'rfq', v_rfq.id::text, v_be_id
  );

  perform public.log_status('rfq', v_rfq.id, null, 'submitted', 'dropship');
  perform public.emit_event('rfq.submitted', 'rfq', v_rfq.id, jsonb_build_object('org_id', v_org, 'source', 'dropship', 'code', v_rfq.code, 'pricing_status', v_pricing_status, 'billing_mode', v_billing_mode));

  return jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'rfq_id', v_rfq.id,
    'rfq_code', v_rfq.code,
    'fee_cents', v_fee,
    'pricing_status', v_pricing_status,
    'billing_mode', v_billing_mode
  );
end $function$;

revoke all on function public.create_dropship_product_request(text,text,text,bigint,text,text[],boolean,text,text[],text) from public, anon;
grant execute on function public.create_dropship_product_request(text,text,text,bigint,text,text[],boolean,text,text[],text) to authenticated, service_role;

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
  v_processing_cents bigint;
  v_shipping_cents bigint;
  v_ship_cost_cents bigint;
  v_markup_pct numeric := public.ds16_shipping_markup_pct();
  v_buyer_price_missing boolean := false;

  -- PV2 typed override detection
  v_has_typed boolean := false;
  v_df public.dropship_fee_versions;
  v_srv public.shipping_rate_versions;
  v_comm public.commercial_rule_versions;
  v_contract public.customer_contract_rates;
  v_divisor numeric := 5000;
  v_step_g integer := 100;
  v_max_weight_g integer;
  v_base_ship bigint := 0;
  v_per_step_ship bigint := 0;
  v_fuel_bp integer := 0;
  v_days_min integer;
  v_days_max integer;
  v_remote_may boolean := false;
  v_df_id uuid := null;
  v_srv_id uuid := null;
  v_ship_res jsonb;
  v_plan_code text;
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
     or v_method not in ('economy', 'standard', 'express', 'self_ship')
     or (v_method <> 'self_ship' and v_incoterm not in ('DDP', 'DAP'))
     or v_quote_mode not in ('catalogue', 'order')
     or v_buyer_currency !~ '^[A-Z]{3}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'Invalid country, shipping method, incoterm, currency, or quote mode');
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

  v_plan_code := public._pricing_org_active_plan(v_org);

  -- Check if any approved+active typed PV2 dropship/shipping rule applies
  select df.* into v_df from public.dropship_fee_versions df
   where public._pricing_is_row_effective(df.status, df.approved_by, df.effective_from, df.effective_to, now(), false)
     and df.currency = 'USD'
     and (df.plan_code is null or df.plan_code = v_plan_code)
     and (df.country is null or df.country = v_country)
     and df.warehouse_code is null
   order by ((df.plan_code is not null)::int * 2 + (df.country is not null)::int) desc, df.effective_from desc nulls last, df.version desc limit 1;

  if v_method <> 'self_ship' then
    select s.* into v_srv from public.shipping_rate_versions s
     where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
       and s.currency = 'USD' and (s.division_code is null or s.division_code in ('DS', 'ALL'))
       and (s.freight_mode is null or s.freight_mode = 'parcel')
       and s.warehouse_code is null
       and (s.country is null or s.country = v_country) and (s.method is null or s.method = v_method)
     order by ((s.division_code = 'DS')::int * 4 + (s.country is not null)::int * 2 + (s.method is not null)::int) desc,
              s.effective_from desc nulls last, s.version desc limit 1;
  end if;

  select cr.* into v_comm from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, now(), false)
     and cr.currency = 'USD' and (cr.ds_shipping_markup_bp is not null or cr.ds_shipping_markup_fixed_minor is not null)
   order by (cr.scope_key = 'default') desc, cr.version desc limit 1;

  v_contract := public._pricing_resolve_contract_rate(v_org, 'dropship', v_plan_code, null, v_country, null, 'DS', now(), false);

  v_has_typed := (v_df.id is not null or v_srv.id is not null or v_comm.id is not null or v_contract.id is not null);

  if not v_has_typed then
    -- 100% Byte-identical legacy path
    if v_method = 'self_ship' then
      return public.ds_self_ship_quote(p_lines, v_country, v_quote_mode, v_is_staff, v_org);
    end if;

    select * into v_rc from public.shipping_rate_cards rc
     where rc.active and rc.country = v_country and rc.method = v_method
     order by rc.base_cents asc, rc.created_at desc limit 1;
    if v_rc.id is null then return jsonb_build_object('ok', false, 'code', 'NO_RATE_SET', 'message', 'No rate set'); end if;

    select * into v_fv from public.fee_versions where status = 'active' limit 1;
    if v_fv.id is null then return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule'); end if;

    for v_line in select * from jsonb_array_elements(p_lines) loop
      v_qty := coalesce((v_line ->> 'qty')::int, 0);
      if v_qty <= 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1'); end if;
      select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
      if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found'); end if;
      select * into v_prod from public.dropship_products where id = v_var.product_id;
      if v_prod.id is null or (not v_is_staff and (v_prod.status <> 'active' or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org) or not public.dropship_product_supplier_eligible(v_prod))) then
        return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'Product is not available');
      end if;
      select * into v_im from public.item_master where id = v_var.item_id;
      if public.calc_billed_weight_g(v_im.id, v_rc.volumetric_divisor, v_rc.step_g) is null then
        return jsonb_build_object('ok', false, 'code', 'WEIGHT_SIZE_MISSING', 'needs_data', true, 'message', 'Weight/size missing');
      end if;
      if (v_im.has_battery and not v_rc.allows_battery) or (v_im.has_liquid and not v_rc.allows_liquid) or (v_im.has_magnet and not v_rc.allows_magnet) or (v_im.has_powder and not v_rc.allows_powder) then
        return jsonb_build_object('ok', false, 'code', 'RESTRICTED_ITEM', 'message', 'Selected shipping method does not support this item');
      end if;
      v_sum_actual_weight_g := v_sum_actual_weight_g + (v_im.weight_g::bigint * v_qty::bigint);
      v_sum_box_volume_cm3 := v_sum_box_volume_cm3 + ((v_im.box_l_cm * v_im.box_w_cm * v_im.box_h_cm) * v_qty::numeric);
      v_total_qty := v_total_qty + v_qty;

      v_tier_cents := null;
      select t.unit_price_cents into v_tier_cents from public.dropship_price_tiers t
       where t.product_id = v_prod.id and t.min_qty <= v_qty order by t.min_qty desc limit 1;
      if v_tier_cents is not null then
        v_unit_prod_cents := greatest(0, v_tier_cents + v_var.price_adjust_cents);
      elsif v_prod.product_price_cents is not null then
        v_unit_prod_cents := greatest(0, v_prod.product_price_cents + v_var.price_adjust_cents);
      else
        select * into v_route from public.dropship_routes r
         where r.product_id = v_prod.id and r.destination_country = v_country and r.shipping_method = v_method and r.is_active limit 1;
        if v_route.id is null then return jsonb_build_object('ok', false, 'code', 'NO_PRODUCT_PRICE', 'message', 'No product price set for this destination'); end if;
        v_unit_prod_cents := greatest(0, (v_route.landed_price_cents - v_route.est_shipping_cents) + v_var.price_adjust_cents);
      end if;
      if v_var.pool_kind = 'private' then v_unit_prod_cents := 0; end if;

      v_line_prod_cents := v_unit_prod_cents * v_qty::bigint;
      v_product_cents := v_product_cents + v_line_prod_cents;

      if v_quote_mode = 'catalogue' then
        v_line_declared_usd_cents := null;
      elsif (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
        v_line_buyer_minor := (v_line ->> 'buyer_paid_cents')::bigint;
        if v_line_buyer_minor < 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_paid_cents must be >= 0'); end if;
        v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
      elsif (v_line ? 'buyer_unit_price_cents') and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb then
        v_line_buyer_minor := (v_line ->> 'buyer_unit_price_cents')::bigint * v_qty::bigint;
        if v_line_buyer_minor < 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'buyer_unit_price_cents must be >= 0'); end if;
        v_line_declared_usd_cents := round(v_line_buyer_minor::numeric * v_fx)::bigint;
      else
        v_buyer_price_missing := true;
        v_line_declared_usd_cents := null;
      end if;
      v_declared_value_usd_cents := v_declared_value_usd_cents + coalesce(v_line_declared_usd_cents, 0);
    end loop;

    v_combined_vol_g := ceil((v_sum_box_volume_cm3 / v_rc.volumetric_divisor) * 1000.0)::bigint;
    v_raw_parcel_weight_g := greatest(v_sum_actual_weight_g, v_combined_vol_g);
    v_billed_weight_g := (ceil(v_raw_parcel_weight_g::numeric / v_rc.step_g::numeric)::integer * v_rc.step_g);
    if v_billed_weight_g > v_rc.max_weight_g then
      return jsonb_build_object('ok', false, 'code', 'MAX_WEIGHT_EXCEEDED', 'message', 'Order exceeds maximum weight for this shipping method');
    end if;

    v_processing_cents := v_fv.pick_pack_first_cents + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents) + v_fv.packaging_cents;
    v_shipping_cents := v_rc.base_cents + ((v_billed_weight_g / v_rc.step_g)::bigint * v_rc.per_100g_cents);
    v_shipping_cents := v_shipping_cents + round(v_shipping_cents::numeric * coalesce(v_rc.fuel_surcharge_bp, 0) / 10000.0)::bigint;
    v_ship_cost_cents := v_shipping_cents;
    v_shipping_cents := round(v_ship_cost_cents::numeric * (100 + v_markup_pct) / 100.0)::bigint;

    return jsonb_build_object(
      'ok', true, 'option', 'octopus_shipping', 'fulfilment_mode', 'octopus_ships',
      'country', v_country, 'shipping_method', v_method, 'incoterm', v_incoterm,
      'total_qty', v_total_qty, 'actual_weight_g', v_sum_actual_weight_g, 'volumetric_weight_g', v_combined_vol_g, 'billed_weight_g', v_billed_weight_g,
      'days_min', v_rc.days_min, 'days_max', v_rc.days_max,
      'product_cents', v_product_cents, 'processing_cents', v_processing_cents, 'shipping_cents', v_shipping_cents,
      'fuel_surcharge_bp', coalesce(v_rc.fuel_surcharge_bp, 0),
      'remote_area_fee_may_apply', coalesce(v_rc.remote_area_fee_cents, 0) > 0,
      'declared_value_usd_cents', case when v_quote_mode = 'catalogue' or v_buyer_price_missing then null else v_declared_value_usd_cents end,
      'buyer_price_missing', v_quote_mode = 'order' and v_buyer_price_missing,
      'duties_status', case when v_incoterm = 'DAP' then 'paid_by_buyer' else 'carrier' end,
      'duties_label', case when v_incoterm = 'DAP' then 'Duties paid by buyer' else 'Included in the shipping price' end,
      'total_known_cents', v_product_cents + v_processing_cents + v_shipping_cents,
      'total_cents', v_product_cents + v_processing_cents + v_shipping_cents,
      'version_ids', jsonb_build_object('shipping_rate_card_id', v_rc.id, 'fee_version_id', v_fv.id)
    ) || case when v_is_staff then jsonb_build_object('shipping_cost_cents', v_ship_cost_cents, 'shipping_markup_pct', v_markup_pct) else '{}'::jsonb end;
  end if;

  -- Typed PV2 path (when dropship_fee_versions / shipping_rate_versions / commercial_rule_versions active)
  if v_df.id is not null then
    if v_df.rate_status in ('UNSET', 'QUOTE_REQUIRED') then
      return jsonb_build_object('ok', false, 'code', 'QUOTE_REQUIRED', 'message', 'Dropship fee requires manual quote');
    elsif v_df.rate_status = 'DISABLED' then
      return jsonb_build_object('ok', false, 'code', 'RATE_DISABLED', 'message', 'Dropship fee is disabled');
    end if;
  end if;

  if v_method = 'self_ship' then
    v_ship_res := public.ds_self_ship_quote(p_lines, v_country, v_quote_mode, v_is_staff, v_org);
    if v_df.id is not null and coalesce((v_ship_res ->> 'ok')::boolean, false) then
      v_total_qty := (v_ship_res ->> 'total_qty')::integer;
      v_processing_cents := coalesce(v_df.pick_pack_first_minor, 0)
        + (greatest(0, v_total_qty - 1)::bigint * coalesce(v_df.pick_pack_extra_minor, 0))
        + coalesce(v_df.standard_packaging_minor, 0);
      v_product_cents := (v_ship_res ->> 'product_cents')::bigint;
      return v_ship_res || jsonb_build_object(
        'processing_cents', v_processing_cents,
        'total_known_cents', v_product_cents + v_processing_cents,
        'total_cents', v_product_cents + v_processing_cents,
        'version_ids', jsonb_build_object('shipping_rate_card_id', null, 'fee_version_id', null, 'dropship_fee_version_id', v_df.id)
      );
    end if;
    return v_ship_res;
  end if;

  if v_srv.id is not null then
    if v_srv.rate_status in ('UNSET', 'QUOTE_REQUIRED') then
      return jsonb_build_object('ok', false, 'code', 'QUOTE_REQUIRED', 'message', 'Shipping rate requires manual quote');
    elsif v_srv.rate_status = 'DISABLED' then
      return jsonb_build_object('ok', false, 'code', 'RATE_DISABLED', 'message', 'Shipping rate is disabled');
    end if;
    v_srv_id := v_srv.id;
    v_divisor := coalesce(v_srv.volumetric_divisor, 5000);
    v_step_g := greatest(1, coalesce(v_srv.step_g, 100));
    v_max_weight_g := coalesce(v_srv.max_weight_g, 999999999);
    v_base_ship := coalesce(v_srv.amount_minor, 0);
    v_per_step_ship := coalesce(v_srv.per_step_minor, 0);
    v_fuel_bp := coalesce(v_srv.fuel_surcharge_bp, 0);
    v_days_min := v_srv.days_min;
    v_days_max := v_srv.days_max;
    v_remote_may := coalesce(v_srv.remote_area_fee_minor, 0) > 0;
  else
    select * into v_rc from public.shipping_rate_cards rc
     where rc.active and rc.country = v_country and rc.method = v_method
     order by rc.base_cents asc, rc.created_at desc limit 1;
    if v_rc.id is null then return jsonb_build_object('ok', false, 'code', 'NO_RATE_SET', 'message', 'No rate set'); end if;
    v_divisor := v_rc.volumetric_divisor;
    v_step_g := v_rc.step_g;
    v_max_weight_g := v_rc.max_weight_g;
    v_base_ship := v_rc.base_cents;
    v_per_step_ship := v_rc.per_100g_cents;
    v_fuel_bp := coalesce(v_rc.fuel_surcharge_bp, 0);
    v_days_min := v_rc.days_min;
    v_days_max := v_rc.days_max;
    v_remote_may := coalesce(v_rc.remote_area_fee_cents, 0) > 0;
  end if;

  if v_df.id is null then
    select * into v_fv from public.fee_versions where status = 'active' limit 1;
    if v_fv.id is null then return jsonb_build_object('ok', false, 'code', 'NO_FEE_VERSION', 'message', 'No active processing fee schedule'); end if;
  else
    v_df_id := v_df.id;
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::int, 0);
    if v_qty <= 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'message', 'Line quantity must be >= 1'); end if;
    select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    if v_var.id is null then return jsonb_build_object('ok', false, 'code', 'VARIANT_NOT_FOUND', 'message', 'Variant not found'); end if;
    select * into v_prod from public.dropship_products where id = v_var.product_id;
    if v_prod.id is null or (not v_is_staff and (v_prod.status <> 'active' or (v_prod.visible_to_org_id is not null and v_prod.visible_to_org_id <> v_org) or not public.dropship_product_supplier_eligible(v_prod))) then
      return jsonb_build_object('ok', false, 'code', 'PRODUCT_NOT_AVAILABLE', 'message', 'Product is not available');
    end if;
    select * into v_im from public.item_master where id = v_var.item_id;
    if public.calc_billed_weight_g(v_im.id, v_divisor, v_step_g) is null then
      return jsonb_build_object('ok', false, 'code', 'WEIGHT_SIZE_MISSING', 'needs_data', true, 'message', 'Weight/size missing');
    end if;
    if v_rc.id is not null and (
      (v_im.has_battery and not v_rc.allows_battery) or (v_im.has_liquid and not v_rc.allows_liquid)
      or (v_im.has_magnet and not v_rc.allows_magnet) or (v_im.has_powder and not v_rc.allows_powder)
    ) then
      return jsonb_build_object('ok', false, 'code', 'RESTRICTED_ITEM', 'message', 'Selected shipping method does not support this item');
    end if;
    v_sum_actual_weight_g := v_sum_actual_weight_g + (v_im.weight_g::bigint * v_qty::bigint);
    v_sum_box_volume_cm3 := v_sum_box_volume_cm3 + ((v_im.box_l_cm * v_im.box_w_cm * v_im.box_h_cm) * v_qty::numeric);
    v_total_qty := v_total_qty + v_qty;

    select t.unit_price_cents into v_tier_cents from public.dropship_price_tiers t
     where t.product_id = v_prod.id and t.min_qty <= v_qty order by t.min_qty desc limit 1;
    v_unit_prod_cents := greatest(0, coalesce(v_tier_cents, v_prod.product_price_cents, 0) + v_var.price_adjust_cents);
    if v_var.pool_kind = 'private' then v_unit_prod_cents := 0; end if;
    v_line_prod_cents := v_unit_prod_cents * v_qty::bigint;
    v_product_cents := v_product_cents + v_line_prod_cents;

    if v_quote_mode = 'catalogue' then
      v_line_declared_usd_cents := null;
    elsif (v_line ? 'buyer_paid_cents') and v_line -> 'buyer_paid_cents' <> 'null'::jsonb then
      v_line_declared_usd_cents := round((v_line ->> 'buyer_paid_cents')::numeric * v_fx)::bigint;
    elsif (v_line ? 'buyer_unit_price_cents') and v_line -> 'buyer_unit_price_cents' <> 'null'::jsonb then
      v_line_declared_usd_cents := round(((v_line ->> 'buyer_unit_price_cents')::bigint * v_qty::bigint)::numeric * v_fx)::bigint;
    else
      v_buyer_price_missing := true;
      v_line_declared_usd_cents := null;
    end if;
    v_declared_value_usd_cents := v_declared_value_usd_cents + coalesce(v_line_declared_usd_cents, 0);
  end loop;

  v_combined_vol_g := ceil((v_sum_box_volume_cm3 / v_divisor) * 1000.0)::bigint;
  v_raw_parcel_weight_g := greatest(v_sum_actual_weight_g, v_combined_vol_g);
  v_billed_weight_g := (ceil(v_raw_parcel_weight_g::numeric / v_step_g::numeric)::integer * v_step_g);
  if v_billed_weight_g > v_max_weight_g then
    return jsonb_build_object('ok', false, 'code', 'MAX_WEIGHT_EXCEEDED', 'message', 'Order exceeds maximum weight for this shipping method');
  end if;

  if v_df.id is not null then
    v_processing_cents := coalesce(v_df.pick_pack_first_minor, 0)
      + (greatest(0, v_total_qty - 1)::bigint * coalesce(v_df.pick_pack_extra_minor, 0))
      + coalesce(v_df.standard_packaging_minor, 0);
  else
    v_processing_cents := v_fv.pick_pack_first_cents + (greatest(0, v_total_qty - 1)::bigint * v_fv.pick_pack_extra_cents) + v_fv.packaging_cents;
  end if;

  v_shipping_cents := v_base_ship + ((v_billed_weight_g / v_step_g)::bigint * v_per_step_ship);
  v_shipping_cents := v_shipping_cents + public.pricing_apply_bp(v_shipping_cents, v_fuel_bp, 'USD');
  v_ship_cost_cents := v_shipping_cents;

  if v_srv.id is not null and v_srv.freight_markup_bp is not null then
    v_markup_pct := v_srv.freight_markup_bp::numeric / 100.0;
    v_shipping_cents := v_ship_cost_cents + public.pricing_apply_bp(v_ship_cost_cents, v_srv.freight_markup_bp, 'USD');
  elsif v_comm.id is not null and v_comm.ds_shipping_markup_bp is not null then
    v_markup_pct := v_comm.ds_shipping_markup_bp::numeric / 100.0;
    v_shipping_cents := v_ship_cost_cents + public.pricing_apply_bp(v_ship_cost_cents, v_comm.ds_shipping_markup_bp, 'USD')
      + coalesce(v_comm.ds_shipping_markup_fixed_minor, 0);
  else
    v_shipping_cents := round(v_ship_cost_cents::numeric * (100 + v_markup_pct) / 100.0)::bigint;
  end if;

  return jsonb_build_object(
    'ok', true, 'option', 'octopus_shipping', 'fulfilment_mode', 'octopus_ships',
    'country', v_country, 'shipping_method', v_method, 'incoterm', v_incoterm,
    'total_qty', v_total_qty, 'actual_weight_g', v_sum_actual_weight_g, 'volumetric_weight_g', v_combined_vol_g, 'billed_weight_g', v_billed_weight_g,
    'days_min', v_days_min, 'days_max', v_days_max,
    'product_cents', v_product_cents, 'processing_cents', v_processing_cents, 'shipping_cents', v_shipping_cents,
    'fuel_surcharge_bp', v_fuel_bp,
    'remote_area_fee_may_apply', v_remote_may,
    'declared_value_usd_cents', case when v_quote_mode = 'catalogue' or v_buyer_price_missing then null else v_declared_value_usd_cents end,
    'buyer_price_missing', v_quote_mode = 'order' and v_buyer_price_missing,
    'duties_status', case when v_incoterm = 'DAP' then 'paid_by_buyer' else 'carrier' end,
    'duties_label', case when v_incoterm = 'DAP' then 'Duties paid by buyer' else 'Included in the shipping price' end,
    'total_known_cents', v_product_cents + v_processing_cents + v_shipping_cents,
    'total_cents', v_product_cents + v_processing_cents + v_shipping_cents,
    'version_ids', jsonb_strip_nulls(jsonb_build_object(
      'shipping_rate_card_id', v_rc.id, 'fee_version_id', v_fv.id,
      'dropship_fee_version_id', v_df_id, 'shipping_rate_version_id', v_srv_id
    ))
  ) || case when v_is_staff then jsonb_build_object('shipping_cost_cents', v_ship_cost_cents, 'shipping_markup_pct', v_markup_pct) else '{}'::jsonb end;
end $function$;

revoke all on function public.get_dropship_order_quote(jsonb,text,text,text,text,numeric,text) from public, anon;
grant execute on function public.get_dropship_order_quote(jsonb,text,text,text,text,numeric,text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.wh_invoice_compute(p_org uuid, p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.wh_clients;
  v_period date := public.wh_month_start(p_month);
  v_start timestamptz;
  v_end timestamptz;
  v_cut timestamptz;
  v_month_secs numeric;
  v_lines jsonb := '[]';
  v_storage jsonb := '[]';
  v_sub bigint;
  v_min public.wh_rate_versions;
  v_min_applies boolean;
  v_topup bigint := 0;
  v_all jsonb;
  v_has_typed boolean := false;
  v_wsr public.wh_service_rate_versions;
  v_contract public.customer_contract_rates;
  v_bound public.charge_bound_rules;
  v_min_monthly bigint := null;
  v_min_ver_id uuid := null;
  v_min_ver_num integer := null;
begin
  select * into c from public.wh_clients where org_id = p_org;
  if c.org_id is null then raise exception 'NOT_A_CLIENT: this company has no 3PL account'; end if;
  v_start := v_period::timestamp at time zone 'Asia/Shanghai';
  v_end := (v_period + interval '1 month')::timestamp at time zone 'Asia/Shanghai';
  v_cut := least(v_end, now());
  v_month_secs := extract(epoch from (v_end - v_start));

  select w.* into v_wsr from public.wh_service_rate_versions w
   where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, least(v_end, now()) - interval '1 second', false)
     and (w.org_id is null or w.org_id = p_org)
     and (w.plan_code is null or w.plan_code = c.plan_code)
     and (w.warehouse_code is null or w.warehouse_code = coalesce(c.preferred_warehouse, public.default_warehouse_code()))
   order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1;

  v_contract := public._pricing_resolve_contract_rate(p_org, '3pl_storage', c.plan_code, c.preferred_warehouse, null, null, '3PL', least(v_end, now()), false);

  v_has_typed := (
    v_wsr.id is not null
    or v_contract.id is not null
    or exists (
      select 1 from public.wh_service_rate_versions w
       where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, least(v_end, now()) - interval '1 second', false)
         and (w.org_id is null or w.org_id = p_org)
         and (w.plan_code is null or w.plan_code = c.plan_code)
         and (
           w.warehouse_code is null
           or w.warehouse_code = c.preferred_warehouse
           or exists (select 1 from public.wh_asns a where a.org_id = p_org and a.warehouse_code = w.warehouse_code and a.status = 'received' and a.received_at >= v_start and a.received_at < v_end)
           or exists (select 1 from public.wh_orders o where o.org_id = p_org and o.source <> 'dropship' and o.warehouse_code = w.warehouse_code and o.shipped_at >= v_start and o.shipped_at < v_end)
           or exists (select 1 from public.wh_returns t where t.org_id = p_org and t.warehouse_code = w.warehouse_code and t.inspected_at >= v_start and t.inspected_at < v_end)
           or exists (select 1 from public.wh_pallet_stays st where st.org_id = p_org and st.warehouse_code = w.warehouse_code and st.started_at < v_cut and coalesce(st.ended_at, v_cut) > v_start)
         )
    )
    or exists (
      select 1 from public.wh_storage_age_tiers t
       where public._pricing_is_row_effective(t.status, t.approved_by, t.effective_from, t.effective_to, least(v_end, now()), false)
         and (t.org_id is null or t.org_id = p_org)
         and (t.plan_code is null or t.plan_code = c.plan_code)
         and (t.warehouse_code is null or t.warehouse_code = c.preferred_warehouse)
    )
    or exists (
      select 1 from public.wh_storage_class_surcharges sc
       where public._pricing_is_row_effective(sc.status, sc.approved_by, sc.effective_from, sc.effective_to, least(v_end, now()), false)
         and (sc.plan_code is null or sc.plan_code = c.plan_code)
         and (sc.warehouse_code is null or sc.warehouse_code = c.preferred_warehouse)
    )
    or exists (
      select 1 from public.charge_bound_rules b
       where public._pricing_is_row_effective(b.status, b.approved_by, b.effective_from, b.effective_to, least(v_end, now()), false)
         and b.target_scope = 'monthly_account' and b.division_code = '3PL'
         and b.rate_status not in ('UNSET', 'DISABLED', 'INTERNAL_COST')
         and b.currency = 'USD'
         and (b.org_id is null or b.org_id = p_org)
         and (b.plan_code is null or b.plan_code = c.plan_code)
         and (b.warehouse_code is null or b.warehouse_code = coalesce(c.preferred_warehouse, public.default_warehouse_code()))
    )
  );

  if not v_has_typed then
    -- Byte-identical legacy path
    with shipped_orders as (
      select o.id, o.code, o.external_ref, o.warehouse_code, o.shipped_at,
             coalesce(nullif((select sum(l.packed_qty) from public.wh_order_lines l where l.order_id = o.id), 0),
                      (select sum(greatest(l.qty - l.short_qty, 0)) from public.wh_order_lines l where l.order_id = o.id), 0)::integer units
        from public.wh_orders o
       where o.org_id = p_org and o.source <> 'dropship' and o.shipped_at >= v_start and o.shipped_at < v_end
    ), ev as (
      select 'receiving'::text kind, 1 ord, a.warehouse_code wh, r.id rv_id, r.version rv, ''::text label_key, 'carton'::text unit_label,
             r.receiving_per_carton_cents unit_cents, a.cartons::numeric qty, (a.cartons is null) unmeasured,
             jsonb_build_object('type', 'asn', 'id', a.id, 'code', a.code, 'at', a.received_at, 'qty', a.cartons) ref, a.received_at ev_at
        from public.wh_asns a
        left join lateral public.wh_rate_at(c.plan_code, a.warehouse_code, a.received_at) r on true
       where a.org_id = p_org and a.status = 'received' and a.received_at >= v_start and a.received_at < v_end
      union all
      select 'pick_first', 3, o.warehouse_code, r.id, r.version, '', 'order', r.pick_pack_first_cents, 1::numeric, false,
             jsonb_build_object('type', 'order', 'id', o.id, 'code', o.code, 'ref', o.external_ref, 'at', o.shipped_at, 'qty', 1, 'units', o.units), o.shipped_at
        from shipped_orders o left join lateral public.wh_rate_at(c.plan_code, o.warehouse_code, o.shipped_at) r on true
       where o.units >= 1
      union all
      select 'pick_extra', 4, o.warehouse_code, r.id, r.version, '', 'item', r.pick_pack_extra_cents, (o.units - 1)::numeric, false,
             jsonb_build_object('type', 'order', 'id', o.id, 'code', o.code, 'ref', o.external_ref, 'at', o.shipped_at, 'qty', o.units - 1, 'units', o.units), o.shipped_at
        from shipped_orders o left join lateral public.wh_rate_at(c.plan_code, o.warehouse_code, o.shipped_at) r on true
       where o.units > 1
      union all
      select 'materials', 5, u.warehouse_code, null::uuid, null::integer, m.name, coalesce(nullif(m.unit, ''), 'unit'), u.unit_charge_cents, u.qty::numeric, false,
             jsonb_build_object('type', 'material', 'id', u.id, 'name', m.name, 'order_id', u.order_id, 'order_code', o.code, 'at', u.created_at, 'qty', u.qty), u.created_at
        from public.wh_material_usage u
        join public.wh_materials m on m.id = u.material_id
        left join public.wh_orders o on o.id = u.order_id
       where u.org_id = p_org and u.voided_at is null and u.created_at >= v_start and u.created_at < v_end
      union all
      select 'returns', 6, t.warehouse_code, null::uuid, null::integer, '', 'item', t.charge_per_item_cents, x.units::numeric, false,
             jsonb_build_object('type', 'return', 'id', t.id, 'code', t.code, 'at', t.inspected_at, 'qty', x.units), t.inspected_at
        from public.wh_returns t
        cross join lateral (select coalesce(t.charge_units, (select sum(l.qty) from public.wh_return_lines l where l.return_id = t.id), 0)::integer units) x
       where t.org_id = p_org and t.inspected_at >= v_start and t.inspected_at < v_end and x.units > 0
    ), grp as (
      select kind, ord, wh, rv_id, rv, label_key, unit_label, unit_cents, unmeasured,
             sum(qty) qty, jsonb_agg(ref order by ev_at, ref ->> 'code') refs
        from ev
       group by kind, ord, wh, rv_id, rv, label_key, unit_label, unit_cents, unmeasured
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'kind', g.kind, 'warehouse_code', g.wh, 'label_key', nullif(g.label_key, ''), 'unit_label', g.unit_label,
             'qty', g.qty, 'unit_cents', g.unit_cents, 'rate_version_id', g.rv_id, 'rate_version', g.rv,
             'status', case when g.unmeasured then 'not_measured' when g.unit_cents is null then 'not_set' else 'billable' end,
             'amount_cents', case when g.unmeasured or g.unit_cents is null then null else round(g.unit_cents * g.qty)::bigint end,
             'refs', g.refs,
             'description', case g.kind
                when 'receiving' then 'Receiving per carton'
                when 'pick_first' then 'Pick and pack · first item per order'
                when 'pick_extra' then 'Pick and pack · each extra item'
                when 'materials' then 'Packaging · ' || g.label_key
                when 'returns' then 'Returns handling per item' end
                || ' · ' || coalesce((select w.name from public.warehouses w where w.code = g.wh), g.wh) || ' (' || g.wh || ')',
             'sort', g.ord)
           order by g.ord, g.wh, g.label_key, g.rv nulls first, g.unit_cents nulls first), '[]')
      into v_lines
      from grp g;

    with st as (
      select s.pallet_id, p.code, s.warehouse_code wh, greatest(s.started_at, v_start) f, least(coalesce(s.ended_at, v_cut), v_cut) t
        from public.wh_pallet_stays s join public.wh_pallets p on p.id = s.pallet_id
       where s.org_id = p_org and s.started_at < v_cut and coalesce(s.ended_at, v_cut) > v_start
    ), whs as (
      select distinct wh from st
    ), pts as (
      select distinct w.wh, x.pt_at
        from whs w
        cross join lateral (
          select v_start pt_at
          union select v_cut
          union select v.effective_from from public.wh_rate_versions v
                 where v.plan_code = c.plan_code and v.status in ('active', 'superseded') and v.effective_from > v_start and v.effective_from < v_cut
                   and (v.warehouse_code = w.wh or v.warehouse_code is null)) x
    ), seg as (
      select wh, pt_at s_from, lead(pt_at) over (partition by wh order by pt_at) s_to from pts
    ), piece as (
      select g.wh, g.s_from, st.pallet_id, st.code, greatest(st.f, g.s_from) pf, least(st.t, g.s_to) pt,
             extract(epoch from (least(st.t, g.s_to) - greatest(st.f, g.s_from))) secs
        from seg g join st on st.wh = g.wh and st.f < g.s_to and st.t > g.s_from
       where g.s_to is not null
    ), rated as (
      select pc.*, rv.id rv_id, rv.version rv, rv.storage_per_pallet_month_cents pal, rv.storage_per_cbm_month_cents cbm
        from piece pc left join lateral public.wh_rate_at(c.plan_code, pc.wh, pc.s_from) rv on true
       where pc.secs > 0
    ), grp as (
      select wh, rv_id, rv, pal, cbm, round(sum(secs) / v_month_secs, 4) qty,
             jsonb_agg(jsonb_build_object('type', 'pallet', 'id', pallet_id, 'code', code, 'from', pf, 'to', pt, 'days', round(secs / 86400.0, 2)) order by code, pf) refs
        from rated group by wh, rv_id, rv, pal, cbm
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'kind', 'storage', 'warehouse_code', g.wh, 'label_key', null, 'unit_label', 'pallet-month', 'qty', g.qty,
             'unit_cents', g.pal, 'rate_version_id', g.rv_id, 'rate_version', g.rv,
             'status', case when g.pal is not null then 'billable' when g.cbm is not null then 'not_measured' else 'not_set' end,
             'amount_cents', case when g.pal is not null then round(g.pal * g.qty)::bigint end,
             'refs', g.refs,
             'description', 'Storage per pallet per month · ' || coalesce((select w.name from public.warehouses w where w.code = g.wh), g.wh) || ' (' || g.wh || ')'
                            || case when g.pal is null and g.cbm is not null then ' — priced per m³, pallet volumes are not measured' else '' end,
             'sort', 2)
           order by g.wh, g.rv nulls first), '[]')
      into v_storage
      from grp g where g.qty > 0;

    select coalesce(jsonb_agg(x order by (x ->> 'sort')::integer, x ->> 'warehouse_code', coalesce(x ->> 'label_key', ''), coalesce((x ->> 'rate_version')::integer, 0)), '[]')
      into v_all
      from jsonb_array_elements(v_lines || v_storage) x;
    select coalesce(sum((x ->> 'amount_cents')::bigint), 0) into v_sub from jsonb_array_elements(v_all) x where x ->> 'status' = 'billable';

    select * into v_min from public.wh_rate_at(c.plan_code, coalesce(c.preferred_warehouse, public.default_warehouse_code()), least(v_end, now()) - interval '1 second');
    v_min_applies := v_min.min_monthly_cents is not null and c.created_at < v_end and (c.status = 'active' or v_sub > 0);
    if v_min_applies and v_sub < v_min.min_monthly_cents then
      v_topup := v_min.min_monthly_cents - v_sub;
      v_all := v_all || jsonb_build_array(jsonb_build_object(
        'kind', 'minimum', 'warehouse_code', null, 'label_key', null, 'unit_label', 'month', 'qty', 1, 'unit_cents', v_topup,
        'rate_version_id', v_min.id, 'rate_version', v_min.version, 'status', 'billable', 'amount_cents', v_topup, 'refs', '[]'::jsonb,
        'description', 'Monthly minimum top-up (plan minimum ' || to_char(v_min.min_monthly_cents / 100.0, 'FM999,999,990.00') || ' USD)', 'sort', 7));
    end if;

    return jsonb_build_object(
      'org_id', p_org, 'period', v_period, 'plan', c.plan_code, 'client_status', c.status,
      'month_closed', v_end <= now(), 'lines', v_all,
      'subtotal_cents', v_sub,
      'minimum', jsonb_build_object('cents', v_min.min_monthly_cents, 'rate_version', v_min.version, 'applies', v_min_applies,
                                    'status', case when v_min.id is null or v_min.min_monthly_cents is null then 'not_set' else 'set' end),
      'topup_cents', v_topup,
      'total_cents', v_sub + v_topup,
      'unbilled_count', (select count(*) from jsonb_array_elements(v_all) x where x ->> 'status' <> 'billable'));
  end if;

  -- PV2 typed 3PL computation over real events (prefers wh_service_rate_versions, falls back to wh_rate_at per warehouse)
  with shipped_orders as (
    select o.id, o.code, o.external_ref, o.warehouse_code, o.shipped_at,
           coalesce(nullif((select sum(l.packed_qty) from public.wh_order_lines l where l.order_id = o.id), 0),
                    (select sum(greatest(l.qty - l.short_qty, 0)) from public.wh_order_lines l where l.order_id = o.id), 0)::integer units
      from public.wh_orders o
     where o.org_id = p_org and o.source <> 'dropship' and o.shipped_at >= v_start and o.shipped_at < v_end
  ), ev as (
    select 'receiving'::text kind, 1 ord, a.warehouse_code wh, coalesce(wsr.id, r.id) rv_id, coalesce(wsr.version, r.version) rv,
           ''::text label_key, 'carton'::text unit_label,
           coalesce(wsr.receiving_per_carton_minor, r.receiving_per_carton_cents) unit_cents,
           coalesce(a.counted_cartons, a.cartons)::numeric qty,
           (coalesce(a.counted_cartons, a.cartons) is null) unmeasured,
           jsonb_build_object('type', 'asn', 'id', a.id, 'code', a.code, 'at', a.received_at, 'qty', coalesce(a.counted_cartons, a.cartons)) ref, a.received_at ev_at
      from public.wh_asns a
      left join lateral (
        select w.* from public.wh_service_rate_versions w
         where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, a.received_at, false)
           and (w.org_id is null or w.org_id = p_org) and (w.plan_code is null or w.plan_code = c.plan_code) and (w.warehouse_code is null or w.warehouse_code = a.warehouse_code)
         order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1
      ) wsr on true
      left join lateral public.wh_rate_at(c.plan_code, a.warehouse_code, a.received_at) r on true
     where a.org_id = p_org and a.status = 'received' and a.received_at >= v_start and a.received_at < v_end
    union all
    select 'pick_first', 3, o.warehouse_code, coalesce(wsr.id, r.id), coalesce(wsr.version, r.version), '', 'order',
           coalesce(wsr.pick_pack_first_minor, r.pick_pack_first_cents), 1::numeric, false,
           jsonb_build_object('type', 'order', 'id', o.id, 'code', o.code, 'ref', o.external_ref, 'at', o.shipped_at, 'qty', 1, 'units', o.units), o.shipped_at
      from shipped_orders o
      left join lateral (
        select w.* from public.wh_service_rate_versions w
         where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, o.shipped_at, false)
           and (w.org_id is null or w.org_id = p_org) and (w.plan_code is null or w.plan_code = c.plan_code) and (w.warehouse_code is null or w.warehouse_code = o.warehouse_code)
         order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1
      ) wsr on true
      left join lateral public.wh_rate_at(c.plan_code, o.warehouse_code, o.shipped_at) r on true
     where o.units >= 1
    union all
    select 'pick_extra', 4, o.warehouse_code, coalesce(wsr.id, r.id), coalesce(wsr.version, r.version), '', 'item',
           coalesce(wsr.pick_pack_extra_minor, r.pick_pack_extra_cents), (o.units - 1)::numeric, false,
           jsonb_build_object('type', 'order', 'id', o.id, 'code', o.code, 'ref', o.external_ref, 'at', o.shipped_at, 'qty', o.units - 1, 'units', o.units), o.shipped_at
      from shipped_orders o
      left join lateral (
        select w.* from public.wh_service_rate_versions w
         where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, o.shipped_at, false)
           and (w.org_id is null or w.org_id = p_org) and (w.plan_code is null or w.plan_code = c.plan_code) and (w.warehouse_code is null or w.warehouse_code = o.warehouse_code)
         order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1
      ) wsr on true
      left join lateral public.wh_rate_at(c.plan_code, o.warehouse_code, o.shipped_at) r on true
     where o.units > 1
    union all
    select 'materials', 5, u.warehouse_code, null::uuid, null::integer, m.name, coalesce(nullif(m.unit, ''), 'unit'), u.unit_charge_cents, u.qty::numeric, false,
           jsonb_build_object('type', 'material', 'id', u.id, 'name', m.name, 'order_id', u.order_id, 'order_code', o.code, 'at', u.created_at, 'qty', u.qty), u.created_at
      from public.wh_material_usage u
      join public.wh_materials m on m.id = u.material_id
      left join public.wh_orders o on o.id = u.order_id
     where u.org_id = p_org and u.voided_at is null and u.created_at >= v_start and u.created_at < v_end
    union all
    select 'returns', 6, t.warehouse_code, wsr.id, wsr.version, '', 'item',
           coalesce(wsr.returns_per_item_minor, t.charge_per_item_cents), x.units::numeric, false,
           jsonb_build_object('type', 'return', 'id', t.id, 'code', t.code, 'at', t.inspected_at, 'qty', x.units), t.inspected_at
      from public.wh_returns t
      cross join lateral (select coalesce(t.charge_units, (select sum(l.qty) from public.wh_return_lines l where l.return_id = t.id), 0)::integer units) x
      left join lateral (
        select w.* from public.wh_service_rate_versions w
         where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, t.inspected_at, false)
           and (w.org_id is null or w.org_id = p_org) and (w.plan_code is null or w.plan_code = c.plan_code) and (w.warehouse_code is null or w.warehouse_code = t.warehouse_code)
         order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1
      ) wsr on true
     where t.org_id = p_org and t.inspected_at >= v_start and t.inspected_at < v_end and x.units > 0
  ), grp as (
    select kind, ord, wh, rv_id, rv, label_key, unit_label, unit_cents, unmeasured,
           sum(qty) qty, jsonb_agg(ref order by ev_at, ref ->> 'code') refs
      from ev
     group by kind, ord, wh, rv_id, rv, label_key, unit_label, unit_cents, unmeasured
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', g.kind, 'warehouse_code', g.wh, 'label_key', nullif(g.label_key, ''), 'unit_label', g.unit_label,
           'qty', g.qty, 'unit_cents', g.unit_cents, 'rate_version_id', g.rv_id, 'rate_version', g.rv,
           'status', case when g.unmeasured then 'not_measured' when g.unit_cents is null then 'not_set' else 'billable' end,
           'amount_cents', case when g.unmeasured or g.unit_cents is null then null else round(g.unit_cents * g.qty)::bigint end,
           'refs', g.refs,
           'description', case g.kind
              when 'receiving' then 'Receiving per carton'
              when 'pick_first' then 'Pick and pack · first item per order'
              when 'pick_extra' then 'Pick and pack · each extra item'
              when 'materials' then 'Packaging · ' || g.label_key
              when 'returns' then 'Returns handling per item' end
              || ' · ' || coalesce((select w.name from public.warehouses w where w.code = g.wh), g.wh) || ' (' || g.wh || ')',
           'sort', g.ord)
         order by g.ord, g.wh, g.label_key, g.rv nulls first, g.unit_cents nulls first), '[]')
    into v_lines
    from grp g;

  with st as (
    select s.pallet_id, p.code, s.warehouse_code wh, greatest(s.started_at, v_start) f, least(coalesce(s.ended_at, v_cut), v_cut) t
      from public.wh_pallet_stays s join public.wh_pallets p on p.id = s.pallet_id
     where s.org_id = p_org and s.started_at < v_cut and coalesce(s.ended_at, v_cut) > v_start
  ), rated as (
    select st.wh, st.pallet_id, st.code, st.f, st.t,
           extract(epoch from (st.t - st.f)) secs,
           coalesce(wsr.id, rv.id) rv_id, coalesce(wsr.version, rv.version) rv,
           coalesce(
             case when v_contract.id is not null and v_contract.unit = 'per_pallet_month' then v_contract.amount_minor end,
             wsr.storage_per_pallet_month_minor,
             rv.storage_per_pallet_month_cents
           ) pal,
           coalesce(wsr.storage_per_cbm_month_minor, rv.storage_per_cbm_month_cents) cbm
      from st
      left join lateral (
        select w.* from public.wh_service_rate_versions w
         where public._pricing_is_row_effective(w.status, w.approved_by, w.effective_from, w.effective_to, st.f, false)
           and (w.org_id is null or w.org_id = p_org) and (w.plan_code is null or w.plan_code = c.plan_code) and (w.warehouse_code is null or w.warehouse_code = st.wh)
         order by ((w.org_id is not null)::int * 4 + (w.warehouse_code is not null)::int * 2 + (w.plan_code is not null)::int) desc, w.effective_from desc nulls last, w.version desc limit 1
      ) wsr on true
      left join lateral public.wh_rate_at(c.plan_code, st.wh, st.f) rv on true
  ), grp as (
    select wh, rv_id, rv, pal, cbm, round(sum(secs) / v_month_secs, 4) qty,
           jsonb_agg(jsonb_build_object('type', 'pallet', 'id', pallet_id, 'code', code, 'from', f, 'to', t, 'days', round(secs / 86400.0, 2)) order by code, f) refs
      from rated where secs > 0 group by wh, rv_id, rv, pal, cbm
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', 'storage', 'warehouse_code', g.wh, 'label_key', null, 'unit_label', 'pallet-month', 'qty', g.qty,
           'unit_cents', g.pal, 'rate_version_id', g.rv_id, 'rate_version', g.rv,
           'status', case when g.pal is not null then 'billable' when g.cbm is not null then 'not_measured' else 'not_set' end,
           'amount_cents', case when g.pal is not null then round(g.pal * g.qty)::bigint end,
           'refs', g.refs,
           'description', 'Storage per pallet per month · ' || coalesce((select w.name from public.warehouses w where w.code = g.wh), g.wh) || ' (' || g.wh || ')',
           'sort', 2)
         order by g.wh, g.rv nulls first), '[]')
    into v_storage
    from grp g where g.qty > 0;

  select coalesce(jsonb_agg(x order by (x ->> 'sort')::integer, x ->> 'warehouse_code', coalesce(x ->> 'label_key', ''), coalesce((x ->> 'rate_version')::integer, 0)), '[]')
    into v_all
    from jsonb_array_elements(v_lines || v_storage) x;
  select coalesce(sum((x ->> 'amount_cents')::bigint), 0) into v_sub from jsonb_array_elements(v_all) x where x ->> 'status' = 'billable';

  select * into v_min from public.wh_rate_at(c.plan_code, coalesce(c.preferred_warehouse, public.default_warehouse_code()), least(v_end, now()) - interval '1 second');
  select b.* into v_bound from public.charge_bound_rules b
   where public._pricing_is_row_effective(b.status, b.approved_by, b.effective_from, b.effective_to, least(v_end, now()), false)
     and b.target_scope = 'monthly_account' and b.division_code = '3PL'
     and b.rate_status not in ('UNSET', 'DISABLED', 'INTERNAL_COST')
     and b.currency = 'USD'
     and (b.org_id is null or b.org_id = p_org)
     and (b.plan_code is null or b.plan_code = c.plan_code)
     and (b.warehouse_code is null or b.warehouse_code = coalesce(c.preferred_warehouse, public.default_warehouse_code()))
   order by ((b.org_id is not null)::int * 4 + (b.warehouse_code is not null)::int * 2 + (b.plan_code is not null)::int) desc, b.version desc limit 1;

  v_min_monthly := coalesce(v_contract.min_monthly_minor, v_bound.min_monthly_minor, v_wsr.min_monthly_minor, v_min.min_monthly_cents);
  v_min_ver_id := coalesce(v_wsr.id, v_min.id);
  v_min_ver_num := coalesce(v_wsr.version, v_min.version);
  v_min_applies := v_min_monthly is not null and c.created_at < v_end and (c.status = 'active' or v_sub > 0);
  if v_min_applies and v_sub < v_min_monthly then
    v_topup := v_min_monthly - v_sub;
    v_all := v_all || jsonb_build_array(jsonb_build_object(
      'kind', 'minimum', 'warehouse_code', null, 'label_key', null, 'unit_label', 'month', 'qty', 1, 'unit_cents', v_topup,
      'rate_version_id', v_min_ver_id, 'rate_version', v_min_ver_num, 'status', 'billable', 'amount_cents', v_topup, 'refs', '[]'::jsonb,
      'description', 'Monthly minimum top-up (plan minimum ' || to_char(v_min_monthly / 100.0, 'FM999,999,990.00') || ' USD)', 'sort', 7));
  end if;

  return jsonb_build_object(
    'org_id', p_org, 'period', v_period, 'plan', c.plan_code, 'client_status', c.status,
    'month_closed', v_end <= now(), 'lines', v_all,
    'subtotal_cents', v_sub,
    'minimum', jsonb_build_object('cents', v_min_monthly, 'rate_version', v_min_ver_num, 'applies', v_min_applies,
                                  'status', case when v_min_monthly is null then 'not_set' else 'set' end),
    'topup_cents', v_topup,
    'total_cents', v_sub + v_topup,
    'unbilled_count', (select count(*) from jsonb_array_elements(v_all) x where x ->> 'status' <> 'billable'));
end $function$;

revoke all on function public.wh_invoice_compute(uuid,date) from public, anon, authenticated;
grant execute on function public.wh_invoice_compute(uuid,date) to service_role;

CREATE OR REPLACE FUNCTION public.quote_carrier_rates(p_carrier_code text, p_country text, p_weight_g integer, p_parcels integer DEFAULT 1)
 RETURNS TABLE(rate_card_id uuid, carrier_code text, method text, carrier_service_code text, service_label text, price_cents bigint, days_min integer, days_max integer, version integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_carrier text := lower(btrim(coalesce(p_carrier_code, '')));
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_weight integer := coalesce(p_weight_g, 0);
  v_parcels integer := greatest(1, coalesce(p_parcels, 1));
  v_has_typed boolean := false;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role' then
    null;
  elsif not (
    is_staff()
    and not distributor_restricted()
    and (
      is_admin()
      or can('orders', 'edit')
      or can('warehouse', 'view')
      or can('finance', 'view')
      or dropship_can_see_costs(division_id_of('DS'))
    )
  ) then
    raise exception 'FORBIDDEN';
  end if;

  if v_weight <= 0 or v_country !~ '^[A-Z]{2}$' then
    return;
  end if;

  select exists (
    select 1 from public.shipping_rate_versions srv
     where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, now(), false)
       and srv.warehouse_code is null
       and srv.rate_status not in ('UNSET', 'QUOTE_REQUIRED', 'INTERNAL_COST')
       and lower(btrim(coalesce(srv.carrier_code, ''))) = v_carrier
       and srv.country = v_country
       and (srv.max_weight_g is null or v_weight <= srv.max_weight_g)
  ) into v_has_typed;

  if v_has_typed then
    return query
      select srv.id as rate_card_id,
             srv.carrier_code,
             coalesce(srv.method, 'standard') as method,
             coalesce(srv.carrier_service_code, 'DEFAULT') as carrier_service_code,
             initcap(coalesce(srv.method, 'standard')) || ' (' || coalesce(srv.carrier_service_code, srv.carrier_code) || ')' as service_label,
             (
               public.pricing_round_half_up(
                 (
                   coalesce(srv.amount_minor, 0)
                   + (ceil(v_weight::numeric / greatest(1, coalesce(srv.step_g, 100))::numeric)::bigint * coalesce(srv.per_step_minor, 0))
                 )::numeric * (10000 + coalesce(srv.fuel_surcharge_bp, 0)) / 10000.0,
                 srv.currency
               ) * v_parcels::bigint
             ) as price_cents,
             srv.days_min,
             srv.days_max,
             srv.version
        from public.shipping_rate_versions srv
       where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, now(), false)
         and srv.warehouse_code is null
         and srv.rate_status not in ('UNSET', 'DISABLED', 'QUOTE_REQUIRED', 'INTERNAL_COST')
         and lower(btrim(coalesce(srv.carrier_code, ''))) = v_carrier
         and srv.country = v_country
         and (srv.max_weight_g is null or v_weight <= srv.max_weight_g)
       order by srv.days_min asc nulls last, price_cents asc;
    return;
  end if;

  -- Byte-identical legacy path
  return query
    select rc.id as rate_card_id,
           rc.carrier_code,
           rc.method,
           rc.carrier_service_code,
           coalesce(rc.service_label, initcap(rc.method) || ' (' || rc.carrier_service_code || ')') as service_label,
           (
             round(
               (
                 rc.base_cents
                 + (ceil(v_weight::numeric / rc.step_g::numeric)::bigint * rc.per_100g_cents)
               )::numeric * (10000 + coalesce(rc.fuel_surcharge_bp, 0)) / 10000.0
             )::bigint * v_parcels::bigint
           ) as price_cents,
           rc.days_min,
           rc.days_max,
           rc.version
      from public.shipping_rate_cards rc
     where rc.active
       and lower(btrim(rc.carrier_code)) = v_carrier
       and rc.country = v_country
       and v_weight <= rc.max_weight_g
     order by rc.days_min asc, price_cents asc;
end $function$;

revoke all on function public.quote_carrier_rates(text,text,integer,integer) from public, anon;
grant execute on function public.quote_carrier_rates(text,text,integer,integer) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.dropship_rate_estimate(p_weight_g integer, p_country text, p_method text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rc public.shipping_rate_cards;
  fv public.fee_versions;
  v_srv public.shipping_rate_versions;
  v_df public.dropship_fee_versions;
  v_step_units bigint;
  v_ship bigint;
  v_fee bigint;
  v_country char(2) := upper(btrim(coalesce(p_country, '')))::char(2);
  v_method text := lower(btrim(coalesce(p_method, '')));
  v_w integer := greatest(1, coalesce(p_weight_g, 250));
begin
  if auth.uid() is not null and not (is_staff() and dropship_can_see_costs(division_id_of('DS'))) then
    raise exception 'FORBIDDEN';
  end if;

  select s.* into v_srv
    from public.shipping_rate_versions s
   where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
     and s.currency = 'USD'
     and (s.division_code is null or s.division_code in ('DS', 'ALL'))
     and (s.freight_mode is null or s.freight_mode = 'parcel')
     and s.warehouse_code is null
     and s.country = v_country and s.method = v_method
     and (s.max_weight_g is null or v_w <= s.max_weight_g)
     and s.rate_status not in ('UNSET', 'QUOTE_REQUIRED', 'INTERNAL_COST')
   order by (s.rate_status = 'DISABLED') desc, s.amount_minor asc nulls last, s.version desc limit 1;

  select d.* into v_df
    from public.dropship_fee_versions d
   where public._pricing_is_row_effective(d.status, d.approved_by, d.effective_from, d.effective_to, now(), false)
     and d.currency = 'USD'
     and d.plan_code is null
     and d.warehouse_code is null
     and (d.country is null or d.country = v_country)
     and d.rate_status not in ('UNSET', 'QUOTE_REQUIRED', 'INTERNAL_COST')
   order by (d.country is not null) desc, d.version desc limit 1;

  if v_srv.rate_status = 'DISABLED' or v_df.rate_status = 'DISABLED' then
    return null;
  end if;

  if v_srv.id is null and v_df.id is null then
    -- Byte-identical legacy path
    select * into rc
      from public.shipping_rate_cards
     where active
       and country = v_country
       and method = v_method
       and v_w <= max_weight_g
     order by base_cents asc
     limit 1;

    if rc.id is null then
      return null;
    end if;

    select * into fv from public.fee_versions where status = 'active' limit 1;
    v_fee := coalesce(fv.pick_pack_first_cents + fv.packaging_cents, 0);
    v_step_units := ceil(v_w::numeric / rc.step_g::numeric)::bigint;
    v_ship := round((rc.base_cents + (v_step_units * rc.per_100g_cents))::numeric * (10000 + coalesce(rc.fuel_surcharge_bp, 0)) / 10000.0)::bigint + v_fee;

    return jsonb_build_object(
      'country', rc.country,
      'shipping_method', rc.method,
      'est_shipping_cents', v_ship,
      'fee_cents', v_fee,
      'est_days_min', rc.days_min,
      'est_days_max', rc.days_max,
      'allows_battery', rc.allows_battery,
      'allows_liquid', rc.allows_liquid
    );
  end if;

  if v_df.id is not null then
    v_fee := coalesce(v_df.pick_pack_first_minor + coalesce(v_df.standard_packaging_minor, 0), 0);
  else
    select * into fv from public.fee_versions where status = 'active' limit 1;
    v_fee := coalesce(fv.pick_pack_first_cents + fv.packaging_cents, 0);
  end if;

  if v_srv.id is not null then
    v_step_units := ceil(v_w::numeric / greatest(1, coalesce(v_srv.step_g, 100))::numeric)::bigint;
    v_ship := public.pricing_round_half_up(
      (coalesce(v_srv.amount_minor, 0) + (v_step_units * coalesce(v_srv.per_step_minor, 0)))::numeric
      * (10000 + coalesce(v_srv.fuel_surcharge_bp, 0)) / 10000.0,
      v_srv.currency
    ) + v_fee;
    return jsonb_build_object(
      'country', coalesce(v_srv.country, v_country),
      'shipping_method', coalesce(v_srv.method, v_method),
      'est_shipping_cents', v_ship,
      'fee_cents', v_fee,
      'est_days_min', v_srv.days_min,
      'est_days_max', v_srv.days_max,
      'allows_battery', false,
      'allows_liquid', false
    );
  end if;

  select * into rc
    from public.shipping_rate_cards
   where active and country = v_country and method = v_method and v_w <= max_weight_g
   order by base_cents asc limit 1;
  if rc.id is null then return null; end if;
  v_step_units := ceil(v_w::numeric / rc.step_g::numeric)::bigint;
  v_ship := round((rc.base_cents + (v_step_units * rc.per_100g_cents))::numeric * (10000 + coalesce(rc.fuel_surcharge_bp, 0)) / 10000.0)::bigint + v_fee;

  return jsonb_build_object(
    'country', rc.country,
    'shipping_method', rc.method,
    'est_shipping_cents', v_ship,
    'fee_cents', v_fee,
    'est_days_min', rc.days_min,
    'est_days_max', rc.days_max,
    'allows_battery', rc.allows_battery,
    'allows_liquid', rc.allows_liquid
  );
end $function$;

revoke all on function public.dropship_rate_estimate(integer,text,text) from public, anon;
grant execute on function public.dropship_rate_estimate(integer,text,text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_payment_checkout(p_org uuid, p_service text, p_payment_option text, p_target_type text, p_target_id uuid, p_base_amount_cents bigint, p_currency text DEFAULT 'USD'::text, p_method_kind text DEFAULT 'card'::text, p_preferred_provider text DEFAULT NULL::text, p_save_payment_method boolean DEFAULT false, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_key text := coalesce(nullif(btrim(coalesce(p_idempotency_key, '')), ''), 'chk:' || p_payment_option || ':' || p_target_type || ':' || p_target_id::text);
  v_existing public.payment_checkouts;
  m public.payment_option_settings;
  prov public.payment_provider_settings;
  v_ord public.orders;
  v_so public.store_orders;
  v_doc public.documents;
  v_pledge public.pool_pledges;
  v_pool public.pools;
  v_order_id uuid := null;
  v_store_order_id uuid := null;
  v_surcharge bigint := 0;
  v_fee bigint := 0;
  v_total bigint;
  v_div uuid;
  v_entity uuid;
  v_sub bigint;
  v_vat_rate_bp int := 0;
  v_vat bigint := 0;
  v_vat_label text := null;
  v_vat_rec record;
  v_id uuid;
  v_bound public.charge_bound_rules;
  v_freeze public.pricing_quote_freezes;
  v_frozen_total bigint;
  v_pcv public.processor_cost_versions;
  v_plan_code text;
  v_org_country char(2);
  v_div_code text := public.division_code_for_service(p_service);
begin
  if p_org is null then raise exception 'NO_ORG'; end if;
  if auth.uid() is not null and not (p_org in (select my_org_ids()) or is_staff()) then
    raise exception 'FORBIDDEN';
  end if;
  if p_payment_option not in ('pay_now', 'payment_protection') then
    raise exception 'INVALID_PAYMENT_OPTION';
  end if;
  if p_base_amount_cents is null or p_base_amount_cents <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;

  select * into v_existing from public.payment_checkouts where idempotency_key = v_key;
  if v_existing.id is not null then
    return jsonb_build_object(
      'checkout_id', v_existing.id, 'order_id', v_existing.order_id, 'store_order_id', v_existing.store_order_id,
      'provider', v_existing.provider, 'provider_session_id', v_existing.provider_session_id,
      'base_amount_cents', v_existing.base_amount_cents,
      'subtotal_cents', v_existing.subtotal_cents, 'vat_cents', v_existing.vat_cents, 'vat_label', v_existing.vat_label,
      'surcharge_cents', v_existing.surcharge_cents, 'total_amount_cents', v_existing.total_amount_cents,
      'currency', v_existing.currency, 'status', v_existing.status, 'repeated', true
    );
  end if;

  select * into m from public.payment_option_settings where service = p_service and option = p_payment_option;
  if m.service is null or not m.enabled then
    raise exception 'OPTION_DISABLED: % is not enabled for %', p_payment_option, p_service;
  end if;
  if p_base_amount_cents < m.min_amount_cents or (m.max_amount_cents is not null and p_base_amount_cents > m.max_amount_cents) then
    raise exception 'AMOUNT_OUT_OF_RANGE';
  end if;

  v_plan_code := public._pricing_org_active_plan(p_org);
  select nullif(upper(btrim(coalesce(o.country, ''))), '')::char(2) into v_org_country from public.organizations o where o.id = p_org;

  -- PV2 charge_bound_rules validation (active only; no-op when table empty)
  select b.* into v_bound
    from public.charge_bound_rules b
   where public._pricing_is_row_effective(b.status, b.approved_by, b.effective_from, b.effective_to, now(), false)
     and b.target_scope in ('order', 'invoice')
     and b.rate_status not in ('UNSET', 'DISABLED', 'INTERNAL_COST')
     and b.currency = upper(coalesce(p_currency, 'USD'))
     and b.warehouse_code is null
     and (b.org_id is null or b.org_id = p_org)
     and (b.service_code is null or b.service_code = p_service)
     and (b.plan_code is null or b.plan_code = v_plan_code)
     and (b.country is null or b.country = v_org_country)
     and (b.division_code is null or b.division_code = v_div_code)
   order by ((b.org_id is not null)::int * 8 + (b.plan_code is not null)::int * 4 + (b.country is not null)::int * 2 + (b.service_code is not null)::int) desc, b.version desc limit 1;
  if v_bound.id is not null then
    if (v_bound.min_amount_minor is not null and p_base_amount_cents < v_bound.min_amount_minor)
       or (v_bound.max_amount_minor is not null and p_base_amount_cents > v_bound.max_amount_minor) then
      raise exception 'AMOUNT_OUT_OF_RANGE';
    end if;
  end if;

  -- PV2 frozen quote validation (no-op unless freeze exists for this target)
  select * into v_freeze
    from public.pricing_quote_freezes f
   where f.target_type = case when p_target_type = 'dropship_order' then 'store_order' else p_target_type end
     and f.target_id = p_target_id
   limit 1;
  if v_freeze.id is not null then
    v_frozen_total := (v_freeze.frozen_payload ->> 'total_minor')::bigint;
    if v_frozen_total is not null and p_base_amount_cents > v_frozen_total then
      raise exception 'AMOUNT_MISMATCH: checkout amount % exceeds frozen calculation %', p_base_amount_cents, v_frozen_total;
    end if;
  end if;

  v_div := payment_division_for_service(p_service);
  v_sub := p_base_amount_cents;
  if p_target_type = 'order' then
    select * into v_ord from public.orders where id = p_target_id for update;
    if v_ord.id is null or v_ord.org_id <> p_org then raise exception 'ORDER_NOT_FOUND'; end if;
    if v_ord.status = 'cancelled' then raise exception 'ORDER_CANCELLED'; end if;
    if upper(coalesce(p_currency, 'USD')) is distinct from btrim(v_ord.currency) then
      raise exception 'CURRENCY_MISMATCH: order expects %, got %', v_ord.currency, p_currency;
    end if;
    if coalesce(v_ord.paid_cents, 0) >= v_ord.total_cents then
      raise exception 'ORDER_ALREADY_PAID';
    end if;
    if coalesce(v_ord.paid_cents, 0) + p_base_amount_cents > v_ord.total_cents then
      raise exception 'INVALID_AMOUNT: remaining order balance is % cents, got % cents',
        greatest(0::bigint, v_ord.total_cents - coalesce(v_ord.paid_cents, 0)), p_base_amount_cents;
    end if;
    if p_payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where (eh.order_id = v_ord.id or (eh.target_type = 'order' and eh.target_id = v_ord.id))
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      raise exception 'HOLD_ALREADY_EXISTS';
    end if;
    v_order_id := v_ord.id;
    v_div := coalesce(v_ord.division_id, v_div);
    v_entity := (select legal_entity_id from public.proforma_invoices where order_id = v_ord.id order by issued_at desc limit 1);
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(p_base_amount_cents, coalesce(v_ord.subtotal_cents, greatest(0::bigint, v_ord.total_cents - coalesce(v_ord.vat_cents, 0))), coalesce(v_ord.vat_cents, 0)) s;
    v_vat_rate_bp := coalesce(v_ord.vat_rate_bp, 0);
    v_vat_label := v_ord.vat_label;
  elsif p_target_type = 'proforma' then
    select * into v_doc from public.documents where id = p_target_id for update;
    if v_doc.id is null or v_doc.org_id <> p_org or v_doc.doc_type <> 'proforma_invoice' then
      raise exception 'DOCUMENT_NOT_FOUND';
    end if;
    if coalesce(v_doc.status, '') in ('void', 'cancelled') then
      raise exception 'PROFORMA_CANCELLED';
    end if;
    if coalesce(v_doc.status, '') in ('invoiced', 'paid')
       or coalesce(v_doc.paid_cents, 0) >= coalesce(v_doc.amount_cents, 0) then
      raise exception 'PROFORMA_ALREADY_PAID';
    end if;
    if upper(coalesce(p_currency, 'USD')) is distinct from btrim(v_doc.currency) then
      raise exception 'CURRENCY_MISMATCH: proforma expects %, got %', v_doc.currency, p_currency;
    end if;
    if coalesce(v_doc.paid_cents, 0) + p_base_amount_cents > coalesce(v_doc.amount_cents, 0) then
      raise exception 'INVALID_AMOUNT: remaining proforma balance is % cents, got % cents',
        greatest(0::bigint, coalesce(v_doc.amount_cents, 0) - coalesce(v_doc.paid_cents, 0)), p_base_amount_cents;
    end if;
    if p_payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where (eh.document_id = v_doc.id or (eh.target_type = 'proforma' and eh.target_id = v_doc.id))
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      raise exception 'HOLD_ALREADY_EXISTS';
    end if;
    v_order_id := v_doc.order_id;
    v_div := coalesce(v_doc.division_id, v_div);
    v_entity := v_doc.legal_entity_id;
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(p_base_amount_cents, coalesce(v_doc.subtotal_cents, greatest(0::bigint, coalesce(v_doc.amount_cents, 0) - coalesce(v_doc.vat_cents, 0))), coalesce(v_doc.vat_cents, 0)) s;
    v_vat_rate_bp := coalesce(v_doc.vat_rate_bp, 0);
    v_vat_label := v_doc.vat_label;
  elsif p_target_type = 'dropship_order' then
    select * into v_so from public.store_orders where id = p_target_id for update;
    if v_so.id is null or v_so.org_id <> p_org then raise exception 'STORE_ORDER_NOT_FOUND'; end if;
    if v_so.cancelled_at is not null then raise exception 'ORDER_CANCELLED'; end if;
    if coalesce(v_so.kind, 'store') = 'sample' then raise exception 'SAMPLE_ORDER_WALLET_ONLY: Sample orders pay directly from your wallet'; end if;
    if v_so.payment_state <> 'unpaid' then raise exception 'ORDER_ALREADY_PAID: store order % is already %', v_so.order_number, v_so.payment_state; end if;
    perform public.assert_dropship_new_activity(p_org);
    if v_so.total_cents is not null and p_base_amount_cents is distinct from v_so.total_cents then
      raise exception 'AMOUNT_MISMATCH: store order expects % cents, got % cents', v_so.total_cents, p_base_amount_cents;
    end if;
    if p_payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where (eh.store_order_id = v_so.id or (eh.target_type = 'dropship_order' and eh.target_id = v_so.id))
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      raise exception 'HOLD_ALREADY_EXISTS';
    end if;
    v_store_order_id := v_so.id;
    v_div := division_id_of('DS');
    v_sub := coalesce(v_so.subtotal_cents, greatest(0::bigint, coalesce(v_so.total_cents, p_base_amount_cents) - coalesce(v_so.vat_cents, 0)));
    v_vat := coalesce(v_so.vat_cents, 0);
    v_vat_rate_bp := coalesce(v_so.vat_rate_bp, 0);
    v_vat_label := v_so.vat_label;
  elsif p_target_type = 'pool_pledge' then
    if p_service <> 'pools' then raise exception 'INVALID_SERVICE_TARGET'; end if;
    select * into v_pledge from public.pool_pledges where id = p_target_id for update;
    if v_pledge.id is null or v_pledge.org_id <> p_org then raise exception 'PLEDGE_NOT_FOUND'; end if;
    if v_pledge.status <> 'pending' then
      raise exception 'PLEDGE_NOT_PENDING: pledge is %', v_pledge.status;
    end if;
    select * into v_pool from public.pools where id = v_pledge.pool_id for update;
    if v_pool.id is null or v_pool.status <> 'open' then
      raise exception 'POOL_NOT_OPEN: %', coalesce(v_pool.status::text, 'missing');
    end if;
    if v_pool.deadline_at <= now() then
      raise exception 'POOL_DEADLINE_PASSED';
    end if;
    if upper(coalesce(p_currency, 'USD')) is distinct from btrim(v_pledge.currency) then
      raise exception 'CURRENCY_MISMATCH: pool pledge expects %, got %', v_pledge.currency, p_currency;
    end if;
    if v_pledge.deposit_minor is null or v_pledge.deposit_minor <= 0 then
      raise exception 'INVALID_AMOUNT';
    end if;
    if p_base_amount_cents is distinct from v_pledge.deposit_minor then
      raise exception 'AMOUNT_MISMATCH: pool pledge expects % cents, got % cents', v_pledge.deposit_minor, p_base_amount_cents;
    end if;
    if p_payment_option = 'payment_protection' and exists (
      select 1 from public.escrow_holds eh
       where eh.target_type = 'pool_pledge' and eh.target_id = v_pledge.id
         and eh.status in ('held', 'partially_released', 'disputed', 'released')
    ) then
      raise exception 'HOLD_ALREADY_EXISTS';
    end if;
    v_div := coalesce(v_pledge.division_id, division_id_of('POOL'));
  end if;

  if p_service = 'dropship' or p_target_type = 'dropship_order' then
    perform public.assert_org_kyc_verified(p_org, 'pay or top up for Dropshipping');
  end if;

  select * into prov
    from public.payment_provider_settings
   where enabled
     and (p_method_kind = any(methods) or 'card' = any(methods))
     and (provider <> 'mock' or exists (select 1 from public.site_settings where key = 'app_environment' and (value #>> '{}') = 'staging'))
   order by (provider = p_preferred_provider) desc, priority asc
   limit 1;

  if prov.provider is null then
    raise exception 'NO_PAYMENT_PROVIDER_ENABLED: no online payment provider is currently switched on';
  end if;

  if p_target_type in ('order', 'proforma', 'dropship_order', 'pool_pledge') then
    select * into v_existing
      from public.payment_checkouts
     where org_id = p_org
       and service = p_service
       and payment_option = p_payment_option
       and target_type = p_target_type
       and target_id = p_target_id
       and base_amount_cents = p_base_amount_cents
       and btrim(currency) = upper(coalesce(p_currency, 'USD'))
       and method_kind = coalesce(p_method_kind, 'card')
       and save_payment_method = coalesce(p_save_payment_method, false)
       and provider = prov.provider
       and status = 'pending'
       and expires_at > now()
     order by created_at desc
     limit 1;
    if v_existing.id is not null then
      return jsonb_build_object(
        'checkout_id', v_existing.id, 'order_id', v_existing.order_id, 'store_order_id', v_existing.store_order_id,
        'provider', v_existing.provider, 'provider_session_id', v_existing.provider_session_id,
        'base_amount_cents', v_existing.base_amount_cents,
        'subtotal_cents', v_existing.subtotal_cents, 'vat_cents', v_existing.vat_cents, 'vat_label', v_existing.vat_label,
        'surcharge_cents', v_existing.surcharge_cents, 'total_amount_cents', v_existing.total_amount_cents,
        'currency', v_existing.currency, 'status', v_existing.status, 'repeated', true
      );
    end if;
  end if;

  v_entity := coalesce(v_entity, prov.legal_entity_id, current_legal_entity_id(now()));

  if p_target_type = 'saas_subscription' then
    select * into v_vat_rec from public.compute_uae_vat(v_entity, p_org, p_base_amount_cents);
    if v_vat_rec.vat_rate_bp > 0 then
      select sp.price_cents into v_sub
        from public.saas_subscriptions sub join public.saas_plans sp on sp.code = sub.plan_code
       where sub.id = p_target_id;
      if v_sub is not null and v_sub <= p_base_amount_cents then
        v_vat := p_base_amount_cents - v_sub;
      else
        select s.subtotal_part, s.vat_part into v_sub, v_vat from public.split_vat_inclusive(p_base_amount_cents, round(p_base_amount_cents::numeric / 1.05)::bigint, p_base_amount_cents - round(p_base_amount_cents::numeric / 1.05)::bigint) s;
      end if;
      v_vat_rate_bp := v_vat_rec.vat_rate_bp;
      v_vat_label := v_vat_rec.vat_label;
    else
      v_vat_label := v_vat_rec.vat_label;
    end if;
  end if;

  -- Check typed processor_cost_versions override; else byte-identical legacy provider fee
  select pc.* into v_pcv
    from public.processor_cost_versions pc
   where public._pricing_is_row_effective(pc.status, pc.approved_by, pc.effective_from, pc.effective_to, now(), false)
     and pc.rate_status not in ('UNSET', 'DISABLED', 'QUOTE_REQUIRED')
     and pc.provider_code = prov.provider
     and pc.currency = upper(coalesce(p_currency, 'USD'))
     and (pc.payment_method is null or pc.payment_method = coalesce(p_method_kind, 'card'))
     and (pc.country is null or pc.country = v_org_country)
   order by ((pc.payment_method is not null)::int * 2 + (pc.country is not null)::int) desc, pc.version desc limit 1;

  if v_pcv.id is not null then
    v_fee := coalesce(public.pricing_apply_bp(p_base_amount_cents, v_pcv.rate_bp, upper(coalesce(p_currency, 'USD'))), 0)
      + coalesce(v_pcv.fixed_cost_minor, v_pcv.amount_minor, 0);
    if v_pcv.fee_direction = 'customer_surcharge' and v_pcv.rate_status <> 'INTERNAL_COST' then
      v_surcharge := v_fee;
    else
      v_surcharge := 0;
    end if;
  else
    v_fee := round((p_base_amount_cents * prov.fee_bp) / 10000.0)::bigint + prov.fee_fixed_cents;
    if prov.fee_mode = 'surcharge' then v_surcharge := v_fee; else v_surcharge := 0; end if;
  end if;
  v_total := p_base_amount_cents + v_surcharge;

  insert into public.payment_checkouts (
    org_id, division_id, legal_entity_id, service, payment_option, target_type, target_id,
    order_id, store_order_id,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label,
    base_amount_cents, surcharge_cents, provider_fee_cents, total_amount_cents, currency,
    provider, method_kind, save_payment_method, status, idempotency_key, created_by
  )
  values (
    p_org, v_div, v_entity, p_service, p_payment_option, p_target_type, p_target_id,
    v_order_id, v_store_order_id,
    v_sub, v_vat_rate_bp, v_vat, v_vat_label,
    p_base_amount_cents, v_surcharge, v_fee, v_total, upper(coalesce(p_currency, 'USD'))::char(3),
    prov.provider, coalesce(p_method_kind, 'card'), coalesce(p_save_payment_method, false), 'pending', v_key, auth.uid()
  )
  returning id into v_id;

  update public.payment_checkouts set provider_session_id = prov.provider || '_sess_' || replace(v_id::text, '-', '') where id = v_id;

  return jsonb_build_object(
    'checkout_id', v_id, 'order_id', v_order_id, 'store_order_id', v_store_order_id,
    'provider', prov.provider, 'provider_session_id', prov.provider || '_sess_' || replace(v_id::text, '-', ''),
    'subtotal_cents', v_sub, 'vat_cents', v_vat, 'vat_label', v_vat_label,
    'base_amount_cents', p_base_amount_cents, 'surcharge_cents', v_surcharge, 'total_amount_cents', v_total,
    'currency', upper(coalesce(p_currency, 'USD')), 'status', 'pending', 'repeated', false
  );
end $function$;

revoke all on function public.create_payment_checkout(uuid,text,text,text,uuid,bigint,text,text,text,boolean,text) from public, anon;
grant execute on function public.create_payment_checkout(uuid,text,text,text,uuid,bigint,text,text,text,boolean,text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public._leakage_has_contract_inclusion(p_org_id uuid, p_service_code text DEFAULT NULL::text, p_product_id uuid DEFAULT NULL::uuid, p_warehouse_code text DEFAULT NULL::text, p_as_of timestamp with time zone DEFAULT now())
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p_org_id is not null and exists (
    select 1
      from public.customer_contract_rates ccr
     where ccr.org_id = p_org_id
       and public._pricing_is_row_effective(ccr.status, ccr.approved_by, ccr.effective_from, ccr.effective_to, coalesce(p_as_of, now()), false)
       and (ccr.plan_code is null or ccr.plan_code = public._pricing_org_active_plan(p_org_id))
       and (p_service_code is null or ccr.service_code is null or ccr.service_code = p_service_code)
       and (p_product_id is null or ccr.product_id is null or ccr.product_id = p_product_id)
       and (p_warehouse_code is null or ccr.warehouse_code is null or ccr.warehouse_code = p_warehouse_code)
       and (
         ccr.rate_status = 'INCLUDED'
         or (ccr.rate_status in ('FIXED', 'USAGE') and ccr.amount_minor = 0)
         or ccr.discount_bp = 10000
       )
  );
$function$;

revoke all on function public._leakage_has_contract_inclusion(uuid,text,uuid,text,timestamp with time zone) from public, anon, authenticated;
grant execute on function public._leakage_has_contract_inclusion(uuid,text,uuid,text,timestamp with time zone) to service_role;

CREATE OR REPLACE FUNCTION public._leakage_has_contract_or_promo_discount(p_org_id uuid, p_service_code text DEFAULT NULL::text, p_product_id uuid DEFAULT NULL::uuid, p_division_code text DEFAULT NULL::text, p_as_of timestamp with time zone DEFAULT now())
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select (
    p_org_id is not null
    and exists (
      select 1
        from public.customer_contract_rates ccr
       where ccr.org_id = p_org_id
         and public._pricing_is_row_effective(ccr.status, ccr.approved_by, ccr.effective_from, ccr.effective_to, coalesce(p_as_of, now()), false)
         and (ccr.plan_code is null or ccr.plan_code = public._pricing_org_active_plan(p_org_id))
         and (p_service_code is null or ccr.service_code is null or ccr.service_code = p_service_code)
         and (p_product_id is null or ccr.product_id is null or ccr.product_id = p_product_id)
         and (p_division_code is null or ccr.division_code is null or ccr.division_code = p_division_code)
         and (ccr.discount_bp is not null or ccr.amount_minor is not null or ccr.rate_status = 'INCLUDED')
    )
  ) or exists (
    select 1
      from public.promotion_rules pr
     where public._pricing_is_row_effective(pr.status, pr.approved_by, pr.effective_from, pr.effective_to, coalesce(p_as_of, now()), false)
       and (pr.org_id is null or pr.org_id = p_org_id)
       and (pr.plan_code is null or pr.plan_code = public._pricing_org_active_plan(p_org_id))
       and (p_service_code is null or pr.service_code is null or pr.service_code = p_service_code)
       and (p_division_code is null or pr.division_code is null or pr.division_code = p_division_code)
  );
$function$;

revoke all on function public._leakage_has_contract_or_promo_discount(uuid,text,uuid,text,timestamp with time zone) from public, anon, authenticated;
grant execute on function public._leakage_has_contract_or_promo_discount(uuid,text,uuid,text,timestamp with time zone) to service_role;

CREATE OR REPLACE FUNCTION public.run_revenue_leakage_scan(p_trigger_source text DEFAULT NULL::text, p_from timestamp with time zone DEFAULT NULL::timestamp with time zone, p_to timestamp with time zone DEFAULT NULL::timestamp with time zone, p_org_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_src text := case
    when lower(btrim(coalesce(p_trigger_source, ''))) in ('cron', 'manual') then lower(btrim(p_trigger_source))
    when v_uid is null then 'cron'
    else 'manual'
  end;
  v_run_id uuid;
  v_total int := 0;
  v_counts_kind jsonb := '{}'::jsonb;
  v_counts_dept jsonb := '{}'::jsonb;
  v_tbl text;
  v_sql text;
  r record;
  v_std_exclusions text[] := array[
    'explicit_free_zero',
    'trial_or_rfq_credit',
    'active_credit_terms',
    'credit_reservation',
    'contractual_inclusion',
    'customer_contract_rates',
    'fca_buyer_collects'
  ];
begin
  -- Finance/pricing staff only (step-up NOT required for read/scan)
  if v_uid is not null then
    if not (
      public.is_staff()
      and not public.distributor_restricted()
      and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
    ) then
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;
  end if;

  if v_src = 'cron' then
    if not pg_try_advisory_xact_lock(hashtext('cron:run_revenue_leakage_scan')) then
      return jsonb_build_object('skipped', true, 'reason', 'lock_held');
    end if;
  end if;

  insert into public.revenue_leakage_runs (
    triggered_by, trigger_source, status, finding_count, window_from, window_to, scoped_org_id
  )
  values (
    v_uid, v_src, 'clean', 0, p_from, p_to, p_org_id
  )
  returning id into v_run_id;

  -- Helper CTE pattern inline per detector, keeping ZERO commercial amounts in findings/summaries.

  -- ── Detector 1: completed_without_billing ───────────────────────────────────────────────────────────────────
  -- 1a. Completed/progressed chargeable service_requests without billable_events or paid invoice
  for r in
    select sr.id, sr.code, sr.org_id, sr.service_code, sr.division_id, sr.created_at
      from public.service_requests sr
     where not coalesce(sr.is_seed, false)
       and (p_org_id is null or sr.org_id = p_org_id)
       and (p_from is null or sr.created_at >= p_from)
       and (p_to is null or sr.created_at < p_to)
       and sr.status in ('paid', 'accepted', 'in_progress', 'report_ready', 'completed')
       and sr.fee_minor > 0
       and coalesce(sr.pricing_status, 'PRICED') <> 'FREE'
       and coalesce(sr.paid_via, '') not in ('free', 'trial', 'credit', 'allowance')
       and not exists (
         select 1 from public.billable_events be
          where be.ref_type = 'service_request' and be.ref_id = sr.id
            and be.status in ('captured', 'pending', 'refunded')
       )
       and not exists (
         select 1 from public.documents d
          where d.org_id = sr.org_id
            and d.doc_type in ('commercial_invoice', 'proforma_invoice', 'receipt')
            and coalesce(d.status, '') not in ('void', 'cancelled')
            and (d.data ->> 'service_request_id' = sr.id::text or d.data ->> 'ref_id' = sr.id::text)
       )
       and not exists (
         select 1 from public.journals j
          where j.ref_type = 'service_request' and j.ref_id = sr.id and not coalesce(j.is_seed, false)
       )
       and not public._leakage_has_active_credit(sr.org_id, 'service_request', sr.id, null, sr.created_at)
       and not public._leakage_has_contract_inclusion(sr.org_id, sr.service_code, sr.product_id, null, sr.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'completed_without_billing:service_request:' || r.id::text,
      'completed_without_billing', 'high',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'service_request', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'service_request', 'ref_id', r.id::text, 'code', r.code, 'service_code', r.service_code)),
      v_std_exclusions,
      format('Service request %s (%s) progressed/completed without a billable_events or billing record.', r.code, r.service_code),
      r.created_at, 'open'
    );
  end loop;

  -- 1b. Chargeable RFQs accepted/quoted without billable_events
  for r in
    select q.id, q.code, q.org_id, q.division_id, q.created_at
      from public.rfqs q
     where not coalesce(q.is_seed, false)
       and (p_org_id is null or q.org_id = p_org_id)
       and (p_from is null or q.created_at >= p_from)
       and (p_to is null or q.created_at < p_to)
       and q.status in ('submitted', 'assigned', 'quoting', 'quoted', 'accepted')
       and q.fee_minor > 0
       and coalesce(q.pricing_status, 'PRICED') = 'PRICED'
       and coalesce(q.billing_mode, '') not in ('trial', 'credit', 'free', 'quote_required')
       and coalesce(q.paid_via, '') not in ('free', 'trial', 'credit', 'allowance', 'quote_required')
       and not exists (
         select 1 from public.billable_events be
          where be.ref_type = 'rfq' and be.ref_id = q.id
            and be.status in ('captured', 'pending', 'refunded')
       )
       and not exists (
         select 1 from public.journals j
          where j.ref_type = 'rfq' and j.ref_id = q.id and not coalesce(j.is_seed, false)
       )
       and not public._leakage_has_active_credit(q.org_id, 'rfq', q.id, null, q.created_at)
       and not public._leakage_has_contract_inclusion(q.org_id, 'rfq', q.product_id, null, q.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'completed_without_billing:rfq:' || r.id::text,
      'completed_without_billing', 'high',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'rfq', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'rfq', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('Chargeable RFQ %s has no matching billable_events or journal record.', r.code),
      r.created_at, 'open'
    );
  end loop;

  -- 1c. Shipped/delivered store_orders without any billing event, intake invoice, intake journal, hold, or store_order journal
  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and (so.merchant_status in ('shipped', 'delivered') or so.staff_stage in ('handed_over', 'delivered'))
       and coalesce(so.total_cents, 0) > 0
       and not exists (
         select 1 from public.billable_events be
          where be.ref_type = 'store_order' and be.ref_id = so.id
            and be.status in ('captured', 'pending', 'refunded')
       )
       and not exists (
         select 1 from public.dropship_order_intake x
          where x.store_order_id = so.id
            and (x.invoice_id is not null or x.charge_journal_id is not null)
       )
       and not exists (
         select 1 from public.escrow_holds eh
          where eh.store_order_id = so.id or (eh.target_type = 'dropship_order' and eh.target_id = so.id)
       )
       and not exists (
         select 1 from public.journals j
          where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false)
       )
       and not public._leakage_has_active_credit(so.org_id, 'dropship_order', so.id, null, so.created_at)
       and not public._leakage_has_contract_inclusion(so.org_id, 'dropship', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'completed_without_billing:store_order:' || r.id::text,
      'completed_without_billing', 'high', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Shipped/delivered dropship order %s has no billing event, invoice, escrow hold, or revenue journal.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  -- 1d. Completed/delivered B2B orders without invoice, payment, billable_event, or revenue journal
  for r in
    select o.id, o.code, o.org_id, o.division_id, o.created_at
      from public.orders o
     where not coalesce(o.is_seed, false)
       and o.status in ('delivered', 'closed')
       and o.total_cents > 0
       and (p_org_id is null or o.org_id = p_org_id)
       and (p_from is null or o.created_at >= p_from)
       and (p_to is null or o.created_at < p_to)
       and not exists (
         select 1 from public.billable_events be
          where be.ref_type = 'order' and be.ref_id = o.id and be.status in ('captured', 'pending', 'refunded')
       )
       and not exists (
         select 1 from public.documents d
          where d.order_id = o.id and d.doc_type in ('commercial_invoice', 'proforma_invoice')
            and coalesce(d.status, '') not in ('void', 'cancelled')
       )
       and not exists (
         select 1 from public.payments p where p.order_id = o.id and p.status = 'confirmed'
       )
       and not public._leakage_has_active_credit(o.org_id, 'order', o.id, o.id, o.created_at)
       and not public._leakage_has_contract_inclusion(o.org_id, 'sourcing', null, null, o.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'completed_without_billing:order:' || r.id::text,
      'completed_without_billing', 'high',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'order', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('Completed B2B order %s has no billing event, invoice, or payment record.', r.code),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 2: chargeable_delivered_unpaid ─────────────────────────────────────────────────────────────────
  -- 2a. B2B orders shipped/delivered/closed with paid_cents < total_cents (excluding active credit terms within net_days & contract inclusions)
  for r in
    select o.id, o.code, o.org_id, o.division_id, coalesce(o.delivered_at, o.created_at) as ev_at
      from public.orders o
     where not coalesce(o.is_seed, false)
       and o.status in ('shipped', 'delivered', 'closed')
       and o.total_cents > 0
       and coalesce(o.paid_cents, 0) < o.total_cents
       and (p_org_id is null or o.org_id = p_org_id)
       and (p_from is null or coalesce(o.delivered_at, o.created_at) >= p_from)
       and (p_to is null or coalesce(o.delivered_at, o.created_at) < p_to)
       and not public._leakage_has_active_credit(o.org_id, 'order', o.id, o.id, coalesce(o.delivered_at, o.created_at))
       and not public._leakage_has_contract_inclusion(o.org_id, 'sourcing', null, null, o.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'chargeable_delivered_unpaid:order:' || r.id::text,
      'chargeable_delivered_unpaid', 'critical',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'order', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('Shipped/delivered B2B order %s remains unpaid without active in-term credit.', r.code),
      r.ev_at, 'open'
    );
  end loop;

  -- 2b. Dropship store_orders shipped/delivered while payment_state = 'unpaid'
  for r in
    select so.id, so.order_number, so.org_id, coalesce(so.delivered_at, so.created_at) as ev_at
      from public.store_orders so
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and coalesce(so.total_cents, 0) > 0
       and so.payment_state = 'unpaid'
       and (so.merchant_status in ('shipped', 'delivered') or so.staff_stage in ('handed_over', 'delivered'))
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or coalesce(so.delivered_at, so.created_at) >= p_from)
       and (p_to is null or coalesce(so.delivered_at, so.created_at) < p_to)
       and not public._leakage_has_active_credit(so.org_id, 'dropship_order', so.id, null, coalesce(so.delivered_at, so.created_at))
       and not public._leakage_has_contract_inclusion(so.org_id, 'dropship', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'chargeable_delivered_unpaid:store_order:' || r.id::text,
      'chargeable_delivered_unpaid', 'critical', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Dropship order %s reached shipped/delivered state while still unpaid.', r.order_number),
      r.ev_at, 'open'
    );
  end loop;

  -- 2c. Delivered service_requests (report_ready/completed) with fee_minor > 0 still unpaid
  for r in
    select sr.id, sr.code, sr.org_id, sr.service_code, sr.division_id, sr.created_at
      from public.service_requests sr
     where not coalesce(sr.is_seed, false)
       and sr.status in ('report_ready', 'completed')
       and sr.fee_minor > 0
       and coalesce(sr.pricing_status, 'PRICED') = 'PRICED'
       and coalesce(sr.paid_via, '') not in ('free', 'trial', 'credit', 'allowance')
       and (p_org_id is null or sr.org_id = p_org_id)
       and (p_from is null or sr.created_at >= p_from)
       and (p_to is null or sr.created_at < p_to)
       and not exists (
         select 1 from public.billable_events be
          where be.ref_type = 'service_request' and be.ref_id = sr.id and be.status = 'captured'
       )
       and not exists (
         select 1 from public.documents d
          where d.org_id = sr.org_id and d.doc_type in ('commercial_invoice', 'receipt')
            and d.status = 'paid'
            and (d.data ->> 'service_request_id' = sr.id::text or d.data ->> 'ref_id' = sr.id::text)
       )
       and not exists (
         select 1 from public.journals j
          where j.ref_type = 'service_request' and j.ref_id = sr.id and not coalesce(j.is_seed, false)
       )
       and not public._leakage_has_active_credit(sr.org_id, 'service_request', sr.id, null, sr.created_at)
       and not public._leakage_has_contract_inclusion(sr.org_id, sr.service_code, sr.product_id, null, sr.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'chargeable_delivered_unpaid:service_request:' || r.id::text,
      'chargeable_delivered_unpaid', 'high',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'service_request', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'service_request', 'ref_id', r.id::text, 'code', r.code, 'service_code', r.service_code)),
      v_std_exclusions,
      format('Service request %s (%s) delivered/completed without captured payment.', r.code, r.service_code),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 3: missing_invoice_record ──────────────────────────────────────────────────────────────────────
  -- 3a. Commercial invoices (> 0) with zero invoice_lines
  for r in
    select d.id, d.number, d.org_id, d.division_id, d.created_at
      from public.documents d
     where not coalesce(d.is_seed, false)
       and d.doc_type = 'commercial_invoice'
       and coalesce(d.status, '') not in ('void', 'cancelled')
       and coalesce(d.amount_cents, 0) > 0
       and (p_org_id is null or d.org_id = p_org_id)
       and (p_from is null or d.created_at >= p_from)
       and (p_to is null or d.created_at < p_to)
       and not exists (select 1 from public.invoice_lines il where il.document_id = d.id)
       and not public._leakage_has_contract_inclusion(d.org_id, d.data ->> 'service', null, null, d.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'missing_invoice_record:document:' || r.id::text,
      'missing_invoice_record', 'medium',
      public._leakage_dept_from_division(r.division_id, 'PLATFORM'),
      r.org_id, 'document', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'document', 'ref_id', r.id::text, 'number', r.number)),
      v_std_exclusions,
      format('Commercial invoice %s has no invoice_lines items.', r.number),
      r.created_at, 'open'
    );
  end loop;

  -- 3b. Captured billable_events (> 0) missing document_id and missing linked invoice/receipt document
  for r in
    select be.id, be.event_key, be.org_id, be.division_id, be.service_code, be.ref_type, be.ref_id, be.created_at
      from public.billable_events be
     where be.status = 'captured'
       and coalesce(be.amount_minor, 0) > 0
       and be.document_id is null
       and (p_org_id is null or be.org_id = p_org_id)
       and (p_from is null or be.created_at >= p_from)
       and (p_to is null or be.created_at < p_to)
       and not exists (
         select 1 from public.documents d
          where d.org_id = be.org_id
            and d.doc_type in ('commercial_invoice', 'receipt', 'proforma_invoice')
            and coalesce(d.status, '') not in ('void', 'cancelled')
            and (
              (be.ref_type = 'order' and d.order_id = be.ref_id)
              or (be.ref_type = 'store_order' and d.data ->> 'store_order_id' = be.ref_id::text)
              or (be.ref_type is not null and be.ref_id is not null and (
                d.data ->> 'ref_id' = be.ref_id::text
                or d.data ->> 'subscription_id' = be.ref_id::text
                or d.data ->> 'service_request_id' = be.ref_id::text
                or d.data ->> 'rfq_id' = be.ref_id::text
              ))
            )
       )
       and not public._leakage_has_contract_inclusion(be.org_id, be.service_code, null, null, be.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'missing_invoice_record:billable_event:' || r.id::text,
      'missing_invoice_record', 'medium',
      public._leakage_dept_from_division(r.division_id, 'PLATFORM'),
      r.org_id, 'billable_event', r.id::text,
      jsonb_build_array(
        jsonb_build_object('ref_type', 'billable_event', 'ref_id', r.id::text, 'event_key', r.event_key, 'service_code', r.service_code),
        jsonb_build_object('ref_type', coalesce(r.ref_type, 'none'), 'ref_id', coalesce(r.ref_id::text, ''))
      ),
      v_std_exclusions,
      format('Captured billable event (%s) has no linked invoice or receipt document.', r.service_code),
      r.created_at, 'open'
    );
  end loop;

  -- 3c. Paid store_orders (kind = 'store', non-escrow-held) without commercial invoice
  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and coalesce(so.kind, 'store') = 'store'
       and so.payment_state = 'paid'
       and coalesce(so.total_cents, 0) > 0
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and not exists (
         select 1 from public.dropship_order_intake x
         join public.documents d on d.id = x.invoice_id
         where x.store_order_id = so.id and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')
       )
       and not exists (
         select 1 from public.documents d
          where d.org_id = so.org_id and d.doc_type = 'commercial_invoice'
            and coalesce(d.status, '') not in ('void', 'cancelled')
            and d.data ->> 'store_order_id' = so.id::text
       )
       and not public._leakage_has_active_credit(so.org_id, 'dropship_order', so.id, null, so.created_at)
       and not public._leakage_has_contract_inclusion(so.org_id, 'dropship', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'missing_invoice_record:store_order:' || r.id::text,
      'missing_invoice_record', 'high', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Paid dropship store order %s is missing its commercial_invoice document.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 4: duplicate_deduction ─────────────────────────────────────────────────────────────────────────
  -- 4a. Multiple captured positive billable_events for the same business reference
  for r in
    select be.org_id, be.service_code, be.ref_type, be.ref_id::text as ref_id,
           max(be.division_id::text)::uuid as division_id,
           min(be.created_at) as first_at,
           jsonb_agg(jsonb_build_object('ref_type', 'billable_event', 'ref_id', be.id::text, 'event_key', be.event_key) order by be.created_at) as evs
      from public.billable_events be
     where be.ref_type is not null
       and be.ref_id is not null
       and be.status in ('captured', 'refunded')
       and coalesce(be.amount_minor, 0) > 0
       and (p_org_id is null or be.org_id = p_org_id)
       and (p_from is null or be.created_at >= p_from)
       and (p_to is null or be.created_at < p_to)
     group by be.org_id, be.service_code, be.ref_type, be.ref_id
    having count(*) > 1
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'duplicate_deduction:be:' || r.service_code || ':' || r.ref_type || ':' || r.ref_id,
      'duplicate_deduction', 'critical',
      public._leakage_dept_from_division(r.division_id, 'WALLET'),
      r.org_id, r.ref_type, r.ref_id,
      r.evs,
      v_std_exclusions,
      format('Multiple captured billable_events detected for %s (%s:%s).', r.service_code, r.ref_type, r.ref_id),
      r.first_at, 'open'
    );
  end loop;

  -- 4b. Duplicate non-order wallet debit journals on the same single-event ref (store_order, rfq, service_request, dropship_plan_charge, saas_subscription)
  for r in
    select le.org_id, j.ref_type, j.ref_id::text as ref_id,
           max(j.division_id::text)::uuid as division_id,
           min(j.created_at) as first_at,
           jsonb_agg(jsonb_build_object('ref_type', 'journal', 'ref_id', j.id::text, 'idempotency_key', j.idempotency_key) order by j.created_at) as evs
      from public.journals j
      join public.ledger_entries le on le.journal_id = j.id
      join public.ledger_accounts la on la.id = le.account_id and la.code like 'wallet:%'
     where not coalesce(j.is_seed, false)
       and j.ref_type in ('store_order', 'rfq', 'service_request', 'dropship_plan_charge', 'saas_subscription')
       and j.ref_id is not null
       and le.debit_cents > 0
       and coalesce(j.idempotency_key, '') !~ '^(ds10-reweigh|escrow-rel|cc):'
       and (p_org_id is null or le.org_id = p_org_id)
       and (p_from is null or j.created_at >= p_from)
       and (p_to is null or j.created_at < p_to)
     group by le.org_id, j.ref_type, j.ref_id
    having count(distinct j.id) > 1
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'duplicate_deduction:journal:' || r.ref_type || ':' || r.ref_id,
      'duplicate_deduction', 'critical',
      public._leakage_dept_from_division(r.division_id, 'WALLET'),
      r.org_id, r.ref_type, r.ref_id,
      r.evs,
      v_std_exclusions,
      format('Multiple wallet debit journals recorded for single business event %s:%s.', r.ref_type, r.ref_id),
      r.first_at, 'open'
    );
  end loop;

  -- ── Detector 5: duplicate_refund ────────────────────────────────────────────────────────────────────────────
  -- 5a. Over-refunded billable_events (completed + pending > captured)
  for r in
    select be.id, be.event_key, be.org_id, be.division_id, be.created_at
      from public.billable_events be
     where be.amount_minor is not null
       and (p_org_id is null or be.org_id = p_org_id)
       and (p_from is null or be.created_at >= p_from)
       and (p_to is null or be.created_at < p_to)
       and (
         be.refunded_minor + be.pending_refund_minor > be.amount_minor
         or coalesce((
           select sum(ber.amount_minor) from public.billable_event_refunds ber
            where ber.billable_event_id = be.id and ber.status in ('completed', 'pending')
         ), 0) > be.amount_minor
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'duplicate_refund:be:' || r.id::text,
      'duplicate_refund', 'critical',
      public._leakage_dept_from_division(r.division_id, 'WALLET'),
      r.org_id, 'billable_event', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'billable_event', 'ref_id', r.id::text, 'event_key', r.event_key)),
      v_std_exclusions,
      'Billable event total completed and pending refunds exceed captured amount.',
      r.created_at, 'open'
    );
  end loop;

  -- 5b. Credit notes exceeding invoice amount or cash/wallet credit notes exceeding paid_cents
  for r in
    select inv.id, inv.number, inv.org_id, inv.division_id, inv.created_at
      from public.documents inv
     where not coalesce(inv.is_seed, false)
       and inv.doc_type = 'commercial_invoice'
       and coalesce(inv.status, '') not in ('void', 'cancelled')
       and (p_org_id is null or inv.org_id = p_org_id)
       and (p_from is null or inv.created_at >= p_from)
       and (p_to is null or inv.created_at < p_to)
       and (
         coalesce((
           select sum(cn.amount_cents) from public.documents cn
            where cn.original_document_id = inv.id and cn.doc_type = 'credit_note' and coalesce(cn.status, '') not in ('void', 'cancelled')
         ), 0) > coalesce(inv.amount_cents, 0)
         or coalesce((
           select sum(cn.amount_cents) from public.documents cn
            where cn.original_document_id = inv.id and cn.doc_type = 'credit_note'
              and coalesce(cn.status, '') not in ('void', 'cancelled')
              and coalesce(cn.data ->> 'refund_destination', 'wallet') <> 'invoice'
         ), 0) > coalesce(inv.paid_cents, 0)
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'duplicate_refund:invoice:' || r.id::text,
      'duplicate_refund', 'critical',
      public._leakage_dept_from_division(r.division_id, 'PLATFORM'),
      r.org_id, 'document', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'document', 'ref_id', r.id::text, 'number', r.number)),
      v_std_exclusions,
      format('Credit notes issued against invoice %s exceed invoice total or paid cash amount.', r.number),
      r.created_at, 'open'
    );
  end loop;

  -- 5c. Over-refunded store_orders / escrow_holds / wallet_holds
  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
      join public.dropship_order_intake x on x.store_order_id = so.id
     where not coalesce(so.is_test, false)
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and x.refunded_cents > coalesce(
         x.charged_cents,
         (select eh.amount_cents from public.escrow_holds eh where eh.id = so.escrow_hold_id),
         case when so.kind = 'sample' and so.payment_state in ('paid', 'refunded') then so.total_cents else 0 end,
         0
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'duplicate_refund:store_order:' || r.id::text,
      'duplicate_refund', 'critical', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Dropship order %s refunded total exceeds paid/charged amount.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 6: incorrect_free_classification (status = 'review', NEVER auto-converted) ─────────────────────
  -- 6a. RFQs marked FREE / zero fee where winning applicable policy (service_rate_versions or service_prices) is chargeable (> 0)
  for r in
    select q.id, q.code, q.org_id, q.division_id, q.created_at
      from public.rfqs q
      cross join lateral (
        select case when exists (select 1 from public.dropship_product_requests dpr where dpr.rfq_id = q.id) then 'dropship_request' else 'rfq' end as svc_code,
               public._pricing_org_active_plan(q.org_id) as org_plan,
               public._leakage_dept_from_division(q.division_id, 'SRC') as div_code,
               nullif(upper(btrim(coalesce(q.destination_country, ''))), '') as dest_country
      ) ctx
      left join lateral (
        select srv.id, srv.rate_status, srv.amount_minor
          from public.service_rate_versions srv
         where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, q.created_at, false)
           and srv.service_code = ctx.svc_code
           and srv.currency = q.currency
           and (srv.plan_code is null or srv.plan_code = ctx.org_plan)
           and (srv.country is null or srv.country = ctx.dest_country)
           and srv.warehouse_code is null
           and (srv.division_code is null or srv.division_code = ctx.div_code or (ctx.svc_code = 'dropship_request' and srv.division_code = 'DS'))
           and srv.rfq_tier is null
           and srv.location_tier is null
           and srv.certificate_scope is null
           and srv.media_scope is null
         order by ((srv.plan_code is not null)::int * 4 + (srv.country is not null)::int * 2 + (srv.division_code is not null)::int) desc,
                  srv.effective_from desc nulls last, srv.version desc, srv.id desc
         limit 1
      ) win_srv on true
     where not coalesce(q.is_seed, false)
       and coalesce(q.fee_minor, 0) = 0
       and coalesce(q.billing_mode, '') not in ('trial', 'credit', 'quote_required')
       and coalesce(q.pricing_status, '') <> 'QUOTE_REQUIRED'
       and (p_org_id is null or q.org_id = p_org_id)
       and (p_from is null or q.created_at >= p_from)
       and (p_to is null or q.created_at < p_to)
       and not exists (
         select 1 from public.rfq_credit_ledger cl
          where cl.ref_type = 'rfq' and cl.ref_id = q.id::text and cl.delta < 0
       )
       and (
         (win_srv.id is not null and win_srv.rate_status in ('FIXED', 'USAGE') and coalesce(win_srv.amount_minor, 0) > 0)
         or (
           win_srv.id is null
           and exists (
             select 1 from public.service_prices sp
              where sp.service_code = ctx.svc_code
                and sp.currency = q.currency
                and coalesce(sp.amount_minor, 0) > 0
           )
         )
       )
       and not public._leakage_has_contract_inclusion(q.org_id, ctx.svc_code, q.product_id, null, q.created_at)
       and not public._leakage_has_active_credit(q.org_id, 'rfq', q.id, null, q.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'incorrect_free_classification:rfq:' || r.id::text,
      'incorrect_free_classification', 'medium',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'rfq', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'rfq', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('RFQ %s is recorded at zero/free without trial, credit, or contractual inclusion while policy is chargeable (review only; never auto-converted).', r.code),
      r.created_at, 'review'
    );
  end loop;

  -- 6b. service_requests marked FREE / zero fee where winning applicable service policy is chargeable (> 0)
  for r in
    select sr.id, sr.code, sr.org_id, sr.service_code, sr.division_id, sr.created_at
      from public.service_requests sr
      cross join lateral (
        select public._pricing_org_active_plan(sr.org_id) as org_plan,
               public._leakage_dept_from_division(sr.division_id, 'SRC') as div_code
      ) ctx
      left join lateral (
        select srv.id, srv.rate_status, srv.amount_minor
          from public.service_rate_versions srv
         where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, sr.created_at, false)
           and srv.service_code = sr.service_code
           and srv.currency = sr.currency
           and (srv.plan_code is null or srv.plan_code = ctx.org_plan)
           and srv.country is null
           and srv.warehouse_code is null
           and (srv.division_code is null or srv.division_code = ctx.div_code)
           and srv.rfq_tier is null
           and srv.location_tier is null
           and srv.certificate_scope is null
           and srv.media_scope is null
         order by ((srv.plan_code is not null)::int * 2 + (srv.division_code is not null)::int) desc,
                  srv.effective_from desc nulls last, srv.version desc, srv.id desc
         limit 1
      ) win_srv on true
     where not coalesce(sr.is_seed, false)
       and coalesce(sr.fee_minor, 0) = 0
       and coalesce(sr.pricing_status, '') <> 'QUOTE_REQUIRED'
       and coalesce(sr.paid_via, '') not in ('trial', 'credit', 'allowance')
       and (p_org_id is null or sr.org_id = p_org_id)
       and (p_from is null or sr.created_at >= p_from)
       and (p_to is null or sr.created_at < p_to)
       and (
         (win_srv.id is not null and win_srv.rate_status in ('FIXED', 'USAGE') and coalesce(win_srv.amount_minor, 0) > 0)
         or (
           win_srv.id is null
           and exists (
             select 1 from public.service_prices sp
              where sp.service_code = sr.service_code
                and sp.currency = sr.currency
                and coalesce(sp.amount_minor, 0) > 0
           )
         )
       )
       and not public._leakage_has_contract_inclusion(sr.org_id, sr.service_code, sr.product_id, null, sr.created_at)
       and not public._leakage_has_active_credit(sr.org_id, 'service_request', sr.id, null, sr.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'incorrect_free_classification:service_request:' || r.id::text,
      'incorrect_free_classification', 'medium',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'service_request', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'service_request', 'ref_id', r.id::text, 'code', r.code, 'service_code', r.service_code)),
      v_std_exclusions,
      format('Service request %s (%s) is recorded at zero/free while policy is chargeable (review only; never auto-converted).', r.code, r.service_code),
      r.created_at, 'review'
    );
  end loop;

  -- ── Detector 7: unapproved_discount ─────────────────────────────────────────────────────────────────────────
  -- 7a. Orders whose subtotal_cents is less than quoted/order line arithmetic (unit_price * qty + shipping) without approved promo/contract/override
  for r in
    select o.id, o.code, o.org_id, o.division_id, o.created_at
      from public.orders o
     where not coalesce(o.is_seed, false)
       and o.status <> 'cancelled'
       and (p_org_id is null or o.org_id = p_org_id)
       and (p_from is null or o.created_at >= p_from)
       and (p_to is null or o.created_at < p_to)
       and (
         (
           o.subtotal_cents is not null
           and o.subtotal_cents < (o.unit_price_cents::bigint * o.quantity::bigint + coalesce(o.shipping_cents, 0))
         )
         or exists (
           select 1 from public.quotes q
            where q.id = o.quote_id and o.unit_price_cents < q.unit_price_cents
         )
       )
       and not public._leakage_has_contract_or_promo_discount(o.org_id, 'sourcing', null, 'SRC', o.created_at)
       and not exists (
         select 1 from public.staff_approvals sa
          where sa.ref_type = 'order' and sa.ref_id = o.id::text and sa.status = 'approved'
       )
       and not exists (
         select 1 from public.pricing_quote_freezes pqf
          where pqf.target_type = 'order' and pqf.target_id = o.id
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unapproved_discount:order:' || r.id::text,
      'unapproved_discount', 'high',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'order', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('B2B order %s reflects a price reduction without an active promotion, contract rate, or approved override.', r.code),
      r.created_at, 'open'
    );
  end loop;

  -- 7b. Invoices where amount_cents < subtotal_cents + vat_cents (unapproved invoice-level discount) without approved credit/promo/contract
  for r in
    select d.id, d.number, d.org_id, d.division_id, d.created_at
      from public.documents d
     where not coalesce(d.is_seed, false)
       and d.doc_type = 'commercial_invoice'
       and coalesce(d.status, '') not in ('void', 'cancelled')
       and d.subtotal_cents is not null
       and coalesce(d.amount_cents, 0) < (d.subtotal_cents + coalesce(d.vat_cents, 0))
       and (p_org_id is null or d.org_id = p_org_id)
       and (p_from is null or d.created_at >= p_from)
       and (p_to is null or d.created_at < p_to)
       and not public._leakage_has_contract_or_promo_discount(d.org_id, d.data ->> 'service', null, null, d.created_at)
       and not exists (
         select 1 from public.staff_approvals sa
          where sa.ref_type = 'document' and sa.ref_id = d.id::text and sa.status = 'approved'
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unapproved_discount:document:' || r.id::text,
      'unapproved_discount', 'high',
      public._leakage_dept_from_division(r.division_id, 'PLATFORM'),
      r.org_id, 'document', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'document', 'ref_id', r.id::text, 'number', r.number)),
      v_std_exclusions,
      format('Commercial invoice %s total is below subtotal + VAT without an approved promotion, contract, or override.', r.number),
      r.created_at, 'open'
    );
  end loop;

  -- 7c. Dropship store_orders whose processing_cents < active fee_versions base pick_pack_first_cents (when fee_version_id is set) without promo/contract
  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
      join public.fee_versions fv on fv.id = so.fee_version_id
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and fv.pick_pack_first_cents is not null
       and fv.pick_pack_first_cents > 0
       and so.processing_cents < fv.pick_pack_first_cents
       and not public._leakage_has_contract_or_promo_discount(so.org_id, 'dropship', null, 'DS', so.created_at)
       and not public._leakage_has_contract_inclusion(so.org_id, 'dropship', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unapproved_discount:store_order:' || r.id::text,
      'unapproved_discount', 'high', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Dropship order %s processing charge is below its fee_version base without approved promotion or contract override.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  -- 7d. Captured billable_events (> 0) below winning applicable service_rate_versions (> 0) without approved promo/contract/override
  for r in
    select be.id, be.event_key, be.org_id, be.division_id, be.service_code, be.created_at
      from public.billable_events be
      cross join lateral (
        select public._pricing_org_active_plan(be.org_id) as org_plan,
               public._leakage_dept_from_division(be.division_id, 'SRC') as div_code
      ) ctx
      join lateral (
        select srv.id, srv.rate_status, srv.amount_minor
          from public.service_rate_versions srv
         where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, be.created_at, false)
           and srv.service_code = be.service_code
           and srv.currency = be.currency
           and (srv.plan_code is null or srv.plan_code = ctx.org_plan)
           and srv.country is null
           and srv.warehouse_code is null
           and (srv.division_code is null or srv.division_code = ctx.div_code)
           and srv.rfq_tier is null
           and srv.location_tier is null
           and srv.certificate_scope is null
           and srv.media_scope is null
         order by ((srv.plan_code is not null)::int * 2 + (srv.division_code is not null)::int) desc,
                  srv.effective_from desc nulls last, srv.version desc, srv.id desc
         limit 1
      ) srv on true
     where be.status = 'captured'
       and coalesce(be.amount_minor, 0) > 0
       and srv.rate_status in ('FIXED', 'USAGE')
       and coalesce(srv.amount_minor, 0) > 0
       and be.amount_minor < srv.amount_minor
       and (p_org_id is null or be.org_id = p_org_id)
       and (p_from is null or be.created_at >= p_from)
       and (p_to is null or be.created_at < p_to)
       and not public._leakage_has_contract_or_promo_discount(be.org_id, be.service_code, null, null, be.created_at)
       and not exists (
         select 1 from public.staff_approvals sa
          where sa.ref_id = coalesce(be.ref_id::text, be.id::text) and sa.status = 'approved'
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unapproved_discount:billable_event:' || r.id::text,
      'unapproved_discount', 'medium',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'billable_event', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'billable_event', 'ref_id', r.id::text, 'event_key', r.event_key, 'service_code', r.service_code)),
      v_std_exclusions,
      format('Captured charge for %s is below active service rate without approved promotion or contract override.', r.service_code),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 8: expired_pricing_config ──────────────────────────────────────────────────────────────────────
  -- 8a. Governed tables: active versions past effective_to still active OR referenced after effective_to
  for v_tbl in
    select gt.table_name
      from public.pricing_governed_tables gt
     where to_regclass(format('public.%I', gt.table_name)) is not null
     order by gt.table_name
  loop
    if exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_tbl and c.column_name = 'effective_to'
    ) then
      v_sql := format(
        $q$
          select t.id, t.scope_key, t.version, t.effective_to
            from public.%I t
           where t.status = 'active'
             and t.effective_to is not null
             and t.effective_to <= now()
             and ($1::timestamptz is null or t.effective_to >= $1)
             and ($2::timestamptz is null or t.effective_to < $2)
        $q$,
        v_tbl
      );
      for r in execute v_sql using p_from, p_to loop
        insert into public.revenue_leakage_findings (
          run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
          evidence_refs, exclusions_checked, summary, occurred_at, status
        ) values (
          v_run_id, 'expired_pricing_config:' || v_tbl || ':' || r.id::text,
          'expired_pricing_config', 'high', 'PLATFORM',
          null, v_tbl, r.id::text,
          jsonb_build_array(jsonb_build_object('ref_type', v_tbl, 'ref_id', r.id::text, 'scope_key', r.scope_key, 'version', r.version, 'effective_to', r.effective_to)),
          array['explicit_free_zero', 'accepted_quote_freeze', 'contractual_inclusion'],
          format('Governed config %s (scope=%s, v%s) remains active past its effective_to timestamp.', v_tbl, r.scope_key, r.version),
          r.effective_to, 'open'
        );
      end loop;
    end if;
  end loop;

  -- 8b. Legacy shipping_rate_cards / wh_rate_versions active past effective_to or referenced by post-expiry transactions
  for r in
    select rc.id, rc.country, rc.method, rc.effective_to
      from public.shipping_rate_cards rc
     where rc.active = true
       and rc.effective_to is not null
       and rc.effective_to <= now()
       and (p_from is null or rc.effective_to >= p_from)
       and (p_to is null or rc.effective_to < p_to)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'expired_pricing_config:shipping_rate_cards:' || r.id::text,
      'expired_pricing_config', 'high', 'SHIP',
      null, 'shipping_rate_cards', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'shipping_rate_cards', 'ref_id', r.id::text, 'country', r.country, 'method', r.method, 'effective_to', r.effective_to)),
      array['explicit_free_zero', 'accepted_quote_freeze', 'contractual_inclusion'],
      format('Shipping rate card (%s/%s) remains active past effective_to.', r.country, r.method),
      r.effective_to, 'open'
    );
  end loop;

  for r in
    select so.id, so.order_number, so.org_id, so.shipping_rate_card_id, rc.effective_to, so.created_at
      from public.store_orders so
      join public.shipping_rate_cards rc on rc.id = so.shipping_rate_card_id
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and rc.effective_to is not null
       and so.created_at > rc.effective_to
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and not exists (
         select 1 from public.pricing_quote_freezes pqf
          where pqf.target_type = 'store_order' and pqf.target_id = so.id and pqf.frozen_at <= rc.effective_to
       )
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'expired_pricing_config:store_order_rc:' || r.id::text,
      'expired_pricing_config', 'high', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(
        jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number),
        jsonb_build_object('ref_type', 'shipping_rate_cards', 'ref_id', r.shipping_rate_card_id::text, 'effective_to', r.effective_to)
      ),
      array['explicit_free_zero', 'accepted_quote_freeze', 'contractual_inclusion'],
      format('Dropship order %s references an expired shipping rate card after effective_to.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  for r in
    select wv.id, wv.plan_code, wv.version, wv.effective_to
      from public.wh_rate_versions wv
     where wv.status = 'active'
       and wv.effective_to is not null
       and wv.effective_to <= now()
       and (p_from is null or wv.effective_to >= p_from)
       and (p_to is null or wv.effective_to < p_to)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'expired_pricing_config:wh_rate_versions:' || r.id::text,
      'expired_pricing_config', 'high', '3PL',
      null, 'wh_rate_versions', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_rate_versions', 'ref_id', r.id::text, 'plan_code', r.plan_code, 'version', r.version, 'effective_to', r.effective_to)),
      array['explicit_free_zero', 'accepted_quote_freeze', 'contractual_inclusion'],
      format('3PL rate version (%s v%s) remains active past effective_to.', r.plan_code, r.version),
      r.effective_to, 'open'
    );
  end loop;

  -- ── Detector 9: unbilled_warehouse_activity ─────────────────────────────────────────────────────────────────
  -- 9a. Received 3PL ASNs without wh_invoice_lines
  for r in
    select a.id, a.code, a.org_id, a.warehouse_code, coalesce(a.received_at, a.created_at) as ev_at
      from public.wh_asns a
     where a.org_id is not null
       and a.status = 'received'
       and (p_org_id is null or a.org_id = p_org_id)
       and (p_from is null or coalesce(a.received_at, a.created_at) >= p_from)
       and (p_to is null or coalesce(a.received_at, a.created_at) < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind in ('receiving', 'receiving_pallet')
            and wl.refs @> jsonb_build_array(jsonb_build_object('id', a.id::text))
       )
       and not exists (
         select 1 from public.wh_rate_versions rv
          where rv.status = 'active' and (rv.warehouse_code = a.warehouse_code or rv.warehouse_code is null)
            and coalesce(rv.receiving_per_carton_cents, 0) = 0 and coalesce(rv.receiving_per_pallet_cents, 0) = 0
       )
       and not public._leakage_has_contract_inclusion(a.org_id, '3pl_receiving', null, a.warehouse_code, coalesce(a.received_at, a.created_at))
       and not public._leakage_has_active_credit(a.org_id, 'wh_asn', a.id, null, coalesce(a.received_at, a.created_at))
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_asn:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_asn', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_asn', 'ref_id', r.id::text, 'code', r.code, 'warehouse_code', r.warehouse_code)),
      v_std_exclusions,
      format('Received 3PL ASN %s has no matching warehouse invoice line.', r.code),
      r.ev_at, 'open'
    );
  end loop;

  -- 9b. Inspected/completed 3PL returns without invoiced_at / wh_invoice_lines
  for r in
    select rt.id, rt.code, rt.org_id, rt.warehouse_code, coalesce(rt.inspected_at, rt.created_at) as ev_at
      from public.wh_returns rt
     where rt.org_id is not null
       and rt.status in ('inspected', 'decided', 'done')
       and rt.invoiced_at is null
       and (rt.charge_cents is null or rt.charge_cents > 0)
       and (p_org_id is null or rt.org_id = p_org_id)
       and (p_from is null or coalesce(rt.inspected_at, rt.created_at) >= p_from)
       and (p_to is null or coalesce(rt.inspected_at, rt.created_at) < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind = 'returns' and wl.refs @> jsonb_build_array(jsonb_build_object('id', rt.id::text))
       )
       and not public._leakage_has_contract_inclusion(rt.org_id, '3pl_returns', null, rt.warehouse_code, coalesce(rt.inspected_at, rt.created_at))
       and not public._leakage_has_active_credit(rt.org_id, 'wh_return', rt.id, null, coalesce(rt.inspected_at, rt.created_at))
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_return:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_return', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_return', 'ref_id', r.id::text, 'code', r.code, 'warehouse_code', r.warehouse_code)),
      v_std_exclusions,
      format('3PL return %s is inspected/completed without being invoiced.', r.code),
      r.ev_at, 'open'
    );
  end loop;

  -- 9c. Non-voided 3PL material usage (excluding dropship wh_orders where org_id is null) without invoiced_at / wh_invoice_lines
  for r in
    select u.id, u.org_id, u.warehouse_code, u.order_id, u.created_at
      from public.wh_material_usage u
      left join public.wh_orders o on o.id = u.order_id
     where u.org_id is not null
       and coalesce(o.source, '') <> 'dropship'
       and u.voided_at is null
       and u.invoiced_at is null
       and coalesce(u.charge_cents, 1) > 0
       and (p_org_id is null or u.org_id = p_org_id)
       and (p_from is null or u.created_at >= p_from)
       and (p_to is null or u.created_at < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind = 'materials' and wl.refs @> jsonb_build_array(jsonb_build_object('id', u.id::text))
       )
       and not public._leakage_has_contract_inclusion(u.org_id, '3pl_materials', null, u.warehouse_code, u.created_at)
       and not public._leakage_has_active_credit(u.org_id, 'wh_material_usage', u.id, null, u.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_material_usage:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_material_usage', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_material_usage', 'ref_id', r.id::text, 'warehouse_code', r.warehouse_code, 'order_id', r.order_id)),
      v_std_exclusions,
      '3PL packaging material usage has not been invoiced.',
      r.created_at, 'open'
    );
  end loop;

  -- 9d. Completed 3PL stock disposals without invoiced_at / wh_invoice_lines
  for r in
    select d.id, d.code, d.org_id, d.warehouse_code, d.raised_at
      from public.wh_stock_disposals d
     where d.org_id is not null
       and d.status = 'done'
       and d.invoiced_at is null
       and (d.charge_cents is null or d.charge_cents > 0)
       and (p_org_id is null or d.org_id = p_org_id)
       and (p_from is null or d.raised_at >= p_from)
       and (p_to is null or d.raised_at < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind = 'disposal' and wl.refs @> jsonb_build_array(jsonb_build_object('id', d.id::text))
       )
       and not public._leakage_has_contract_inclusion(d.org_id, '3pl_disposal', null, d.warehouse_code, d.raised_at)
       and not public._leakage_has_active_credit(d.org_id, 'wh_stock_disposal', d.id, null, d.raised_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_stock_disposal:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_stock_disposal', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_stock_disposal', 'ref_id', r.id::text, 'code', r.code, 'warehouse_code', r.warehouse_code)),
      v_std_exclusions,
      format('Completed 3PL stock disposal %s has no invoice line.', r.code),
      r.raised_at, 'open'
    );
  end loop;

  -- 9e. Billable 3PL counts (not covered by 05 QC) without wh_invoice_lines
  for r in
    select wc.id, a.org_id, a.warehouse_code, wc.created_at
      from public.wh_counts wc
      join public.wh_asn_lines al on al.id = wc.line_id
      join public.wh_asns a on a.id = al.asn_id
     where a.org_id is not null
       and wc.billable = true
       and wc.qc_covered_order_id is null
       and (p_org_id is null or a.org_id = p_org_id)
       and (p_from is null or wc.created_at >= p_from)
       and (p_to is null or wc.created_at < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind = 'counting' and wl.refs @> jsonb_build_array(jsonb_build_object('id', wc.id::text))
       )
       and not public._leakage_has_contract_inclusion(a.org_id, '3pl_counting', null, a.warehouse_code, wc.created_at)
       and not public._leakage_has_active_credit(a.org_id, 'wh_count', wc.id, null, wc.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_count:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_count', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_count', 'ref_id', r.id::text, 'warehouse_code', r.warehouse_code)),
      v_std_exclusions,
      'Billable 3PL count activity has no matching warehouse invoice line.',
      r.created_at, 'open'
    );
  end loop;

  -- 9f. Completed pallet stays without wh_invoice_lines
  for r in
    select ps.id, ps.pallet_id, ps.org_id, ps.warehouse_code, coalesce(ps.ended_at, ps.started_at) as ev_at
      from public.wh_pallet_stays ps
     where ps.org_id is not null
       and ps.ended_at is not null
       and (p_org_id is null or ps.org_id = p_org_id)
       and (p_from is null or coalesce(ps.ended_at, ps.started_at) >= p_from)
       and (p_to is null or coalesce(ps.ended_at, ps.started_at) < p_to)
       and not exists (
         select 1 from public.wh_invoice_lines wl
          where wl.kind = 'storage'
            and (
              wl.refs @> jsonb_build_array(jsonb_build_object('id', ps.pallet_id::text))
              or wl.refs @> jsonb_build_array(jsonb_build_object('id', ps.id::text))
            )
       )
       and not public._leakage_has_contract_inclusion(ps.org_id, '3pl_storage', null, ps.warehouse_code, coalesce(ps.ended_at, ps.started_at))
       and not public._leakage_has_active_credit(ps.org_id, 'wh_pallet_stay', ps.id, null, coalesce(ps.ended_at, ps.started_at))
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'unbilled_warehouse_activity:wh_pallet_stay:' || r.id::text,
      'unbilled_warehouse_activity', 'medium', '3PL',
      r.org_id, 'wh_pallet_stay', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'wh_pallet_stay', 'ref_id', r.id::text, 'pallet_id', r.pallet_id::text, 'warehouse_code', r.warehouse_code)),
      v_std_exclusions,
      'Ended 3PL pallet storage stay has no storage invoice line.',
      r.ev_at, 'open'
    );
  end loop;

  -- ── Detector 10: carrier_cost_exceeds_shipping_charge (M305 exp:shipping:carrier vs shipping revenue) ───────
  -- 10a. Store orders: M305 ds_order_costs.shipping_cost_cents (or ledger exp:shipping:carrier) > shipping_cents (or rev:shipping:partner)
  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
      left join public.ds_order_costs oc on oc.store_order_id = so.id
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and coalesce(so.fulfilment_mode, 'octopus_ships') <> 'buyer_collects'
       and so.shipping_cents is not null
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and (
         (oc.store_order_id is not null and oc.shipping_cost_cents > so.shipping_cents)
         or coalesce((
           select sum(le.debit_cents - le.credit_cents)
             from public.ledger_entries le
             join public.ledger_accounts la on la.id = le.account_id
             join public.journals j on j.id = le.journal_id
            where j.ref_type = 'store_order' and j.ref_id = so.id
              and la.code = 'exp:shipping:carrier'
              and not coalesce(j.is_seed, false)
         ), 0) > greatest(
           coalesce((
             select sum(le.credit_cents - le.debit_cents)
               from public.ledger_entries le
               join public.ledger_accounts la on la.id = le.account_id
               join public.journals j on j.id = le.journal_id
              where j.ref_type = 'store_order' and j.ref_id = so.id
                and la.code = 'rev:shipping:partner'
                and not coalesce(j.is_seed, false)
           ), 0),
           so.shipping_cents
         )
       )
       and not public._leakage_has_contract_inclusion(so.org_id, 'shipping', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'carrier_cost_exceeds_shipping_charge:store_order:' || r.id::text,
      'carrier_cost_exceeds_shipping_charge', 'high', 'SHIP',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Carrier shipping cost (exp:shipping:carrier) exceeds customer shipping charge on dropship order %s.', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  -- 10b. B2B shipments: shipments.rate_cents > orders.shipping_cents (excluding EXW buyer_collects and contract inclusions)
  for r in
    select s.id, s.code, o.id as order_id, o.code as order_code, o.org_id, o.division_id, s.created_at
      from public.shipments s
      join public.orders o on o.id = s.order_id
     where not coalesce(s.is_seed, false)
       and not coalesce(o.is_seed, false)
       and o.status <> 'cancelled'
       and coalesce(upper(o.incoterm), '') <> 'EXW'
       and s.rate_cents is not null
       and s.rate_cents > coalesce(o.shipping_cents, 0)
       and (p_org_id is null or o.org_id = p_org_id)
       and (p_from is null or s.created_at >= p_from)
       and (p_to is null or s.created_at < p_to)
       and not public._leakage_has_contract_inclusion(o.org_id, 'shipping', null, null, s.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'carrier_cost_exceeds_shipping_charge:shipment:' || r.id::text,
      'carrier_cost_exceeds_shipping_charge', 'high',
      public._leakage_dept_from_division(r.division_id, 'SHIP'),
      r.org_id, 'shipment', r.id::text,
      jsonb_build_array(
        jsonb_build_object('ref_type', 'shipment', 'ref_id', r.id::text, 'code', r.code),
        jsonb_build_object('ref_type', 'order', 'ref_id', r.order_id::text, 'code', r.order_code)
      ),
      v_std_exclusions,
      format('B2B shipment %s carrier cost exceeds customer shipping charge on order %s.', r.code, r.order_code),
      r.created_at, 'open'
    );
  end loop;

  -- ── Detector 11: negative_contribution ──────────────────────────────────────────────────────────────────────
  -- 11a. Store orders with complete known costs where subtotal/total < goods_cost + shipping_cost
  for r in
    select so.id, so.order_number, so.org_id, so.created_at
      from public.store_orders so
      join public.ds_order_costs oc on oc.store_order_id = so.id
     where not coalesce(so.is_test, false)
       and so.cancelled_at is null
       and so.payment_state <> 'refunded'
       and oc.goods_cost_basis not in ('none', 'mixed')
       and (p_org_id is null or so.org_id = p_org_id)
       and (p_from is null or so.created_at >= p_from)
       and (p_to is null or so.created_at < p_to)
       and coalesce(so.subtotal_cents, so.total_cents, 0) > 0
       and coalesce(so.subtotal_cents, so.total_cents, 0) < (coalesce(oc.goods_cost_cents, 0) + coalesce(oc.shipping_cost_cents, 0))
       and not public._leakage_has_contract_inclusion(so.org_id, 'dropship', null, null, so.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'negative_contribution:store_order:' || r.id::text,
      'negative_contribution', 'critical', 'DS',
      r.org_id, 'store_order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'store_order', 'ref_id', r.id::text, 'order_number', r.order_number)),
      v_std_exclusions,
      format('Dropship order %s has negative contribution (known direct variable costs exceed net revenue).', r.order_number),
      r.created_at, 'open'
    );
  end loop;

  -- 11b. B2B orders with known supplier_cost_minor where net revenue < supplier_cost + carrier cost
  for r in
    select o.id, o.code, o.org_id, o.division_id, o.created_at
      from public.orders o
     where not coalesce(o.is_seed, false)
       and o.status <> 'cancelled'
       and o.supplier_cost_minor is not null
       and (p_org_id is null or o.org_id = p_org_id)
       and (p_from is null or o.created_at >= p_from)
       and (p_to is null or o.created_at < p_to)
       and coalesce(o.subtotal_cents, o.total_cents, 0) > 0
       and coalesce(o.subtotal_cents, o.total_cents, 0) < (
         o.supplier_cost_minor + coalesce((select sum(s.rate_cents) from public.shipments s where s.order_id = o.id and not coalesce(s.is_seed, false)), 0)
       )
       and not public._leakage_has_contract_inclusion(o.org_id, 'sourcing', null, null, o.created_at)
  loop
    insert into public.revenue_leakage_findings (
      run_id, finding_key, kind, severity, department, org_id, ref_type, ref_id,
      evidence_refs, exclusions_checked, summary, occurred_at, status
    ) values (
      v_run_id, 'negative_contribution:order:' || r.id::text,
      'negative_contribution', 'critical',
      public._leakage_dept_from_division(r.division_id, 'SRC'),
      r.org_id, 'order', r.id::text,
      jsonb_build_array(jsonb_build_object('ref_type', 'order', 'ref_id', r.id::text, 'code', r.code)),
      v_std_exclusions,
      format('B2B order %s has negative contribution (direct supplier and shipping costs exceed net revenue).', r.code),
      r.created_at, 'open'
    );
  end loop;

  -- ── Summaries (counts only; NO commercial values) ───────────────────────────────────────────────────────────
  select count(*)::int into v_total from public.revenue_leakage_findings where run_id = v_run_id;

  select coalesce(jsonb_object_agg(k, cnt), '{}'::jsonb)
    into v_counts_kind
    from (select kind as k, count(*)::int as cnt from public.revenue_leakage_findings where run_id = v_run_id group by kind) t;

  select coalesce(jsonb_object_agg(d, cnt), '{}'::jsonb)
    into v_counts_dept
    from (select department as d, count(*)::int as cnt from public.revenue_leakage_findings where run_id = v_run_id group by department) t;

  update public.revenue_leakage_runs
     set status = case when v_total = 0 then 'clean' else 'findings_found' end,
         finding_count = v_total,
         counts_by_kind = v_counts_kind,
         counts_by_department = v_counts_dept
   where id = v_run_id;

  if v_total > 0 then
    perform public.staff_notify(
      null,
      case when exists (select 1 from public.user_roles ur join public.profiles p on p.id = ur.user_id and p.active where ur.role_code = 'finance') then 'finance' else 'admin' end,
      'pricing.revenue_leakage_alert',
      format('Revenue leakage scan found %s item(s)', v_total),
      format('Leakage run detected %s item(s) across %s detector category(ies). Review in Pricing / Finance.', v_total, (select count(*) from jsonb_object_keys(v_counts_kind))),
      '/admin/pricing/readiness',
      'revenue_leakage_run',
      v_run_id::text,
      'leakage-scan:' || v_run_id::text
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'run_id', v_run_id,
    'trigger_source', v_src,
    'status', case when v_total = 0 then 'clean' else 'findings_found' end,
    'finding_count', v_total,
    'counts_by_kind', v_counts_kind,
    'counts_by_department', v_counts_dept
  );
end $function$;

revoke all on function public.run_revenue_leakage_scan(text,timestamp with time zone,timestamp with time zone,uuid) from public, anon;
grant execute on function public.run_revenue_leakage_scan(text,timestamp with time zone,timestamp with time zone,uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public._pricing_eval_quote_loss_flag(p_quote_type text, p_quote_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_type text := lower(btrim(coalesce(p_quote_type, '')));
  v_org_id uuid;
  v_code text;
  v_cur text := 'USD';
  v_sell_minor bigint;
  v_cost_minor bigint;
  v_margin_bp integer;
  v_min_margin_bp integer;
  v_flag_kind text := 'ok';
  v_flagged boolean := false;
  v_app_id uuid;
  v_app_status text;
begin
  if v_type not in ('quote', 'brand_quote', 'tk_quote') then
    raise exception 'INVALID_QUOTE_TYPE: expected quote, brand_quote, or tk_quote' using errcode = 'P0001';
  end if;

  if v_type = 'quote' then
    select q.code, r.org_id, trim(q.currency),
           (q.unit_price_cents::bigint * q.quantity::bigint + coalesce(q.shipping_cents, 0)),
           case when q.supplier_cost_minor is not null then (q.supplier_cost_minor::bigint * q.quantity::bigint) else null end
      into v_code, v_org_id, v_cur, v_sell_minor, v_cost_minor
      from public.quotes q
      join public.rfqs r on r.id = q.rfq_id
     where q.id = p_quote_id;

    if v_code is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;

    select sa.id, sa.status::text
      into v_app_id, v_app_status
      from public.staff_approvals sa
     where sa.ref_type in ('quote', 'order')
       and sa.ref_id = p_quote_id::text
     order by sa.requested_at desc
     limit 1;
  elsif v_type = 'brand_quote' then
    select bp.ref || ':v' || bq.version::text, bp.org_id, trim(bq.currency),
           coalesce(bq.subtotal_minor, bq.total_minor),
           case
             when exists (select 1 from public.brand_quote_lines bql where bql.brand_quote_id = bq.id)
                  and not exists (select 1 from public.brand_quote_lines bql where bql.brand_quote_id = bq.id and bql.cost_minor is null)
             then (select sum(bql.cost_minor)::bigint from public.brand_quote_lines bql where bql.brand_quote_id = bq.id)
             else null
           end
      into v_code, v_org_id, v_cur, v_sell_minor, v_cost_minor
      from public.brand_quotes bq
      join public.brand_projects bp on bp.id = bq.brand_project_id
     where bq.id = p_quote_id;

    if v_code is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;

    select sa.id, sa.status::text
      into v_app_id, v_app_status
      from public.staff_approvals sa
     where sa.ref_type = 'brand_quote' and sa.ref_id = p_quote_id::text
     order by sa.requested_at desc
     limit 1;
  else
    select tp.code || ':v' || tq.version::text, tp.org_id, trim(tq.currency),
           tq.total_cents,
           case
             when exists (select 1 from public.tk_client_quote_lines l where l.quote_id = tq.id)
                  and not exists (
                    select 1 from public.tk_client_quote_lines l
                    left join public.tk_client_quote_line_costs lc on lc.line_id = l.id
                    where l.quote_id = tq.id and lc.unit_cost_cents is null
                  )
             then (
               select sum(lc.unit_cost_cents::bigint * l.qty::bigint)::bigint
                 from public.tk_client_quote_lines l
                 join public.tk_client_quote_line_costs lc on lc.line_id = l.id
                where l.quote_id = tq.id
             )
             else null
           end
      into v_code, v_org_id, v_cur, v_sell_minor, v_cost_minor
      from public.tk_client_quotes tq
      join public.tk_client_projects tp on tp.id = tq.project_id
     where tq.id = p_quote_id;

    if v_code is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;

    select sa.id, sa.status::text
      into v_app_id, v_app_status
      from public.staff_approvals sa
     where sa.ref_type = 'tk_quote' and sa.ref_id = p_quote_id::text
     order by sa.requested_at desc
     limit 1;
  end if;

  select cr.sourcing_min_margin_bp
    into v_min_margin_bp
    from public.commercial_rule_versions cr
   where public._pricing_is_row_effective(cr.status, cr.approved_by, cr.effective_from, cr.effective_to, now(), false)
     and cr.sourcing_min_margin_bp is not null
   order by (cr.currency = v_cur) desc, (cr.scope_key = 'default') desc, cr.effective_from desc nulls last, cr.version desc
   limit 1;

  if v_cost_minor is null or v_sell_minor is null then
    v_flag_kind := 'unknown_cost';
    v_flagged := true;
    v_margin_bp := null;
  else
    if v_sell_minor > 0 then
      v_margin_bp := round(((v_sell_minor - v_cost_minor)::numeric(24,8) / v_sell_minor::numeric(24,8)) * 10000)::integer;
    else
      v_margin_bp := case when v_cost_minor > 0 then -10000 else 0 end;
    end if;

    if v_sell_minor < v_cost_minor then
      v_flag_kind := 'loss_making';
      v_flagged := true;
    elsif v_min_margin_bp is not null and v_margin_bp < v_min_margin_bp then
      v_flag_kind := 'below_min_margin';
      v_flagged := true;
    else
      v_flag_kind := 'ok';
      v_flagged := false;
    end if;
  end if;

  return jsonb_build_object(
    'quote_type', v_type,
    'quote_id', p_quote_id,
    'quote_code', v_code,
    'org_id', v_org_id,
    'currency', v_cur,
    'flagged', v_flagged,
    'flag_kind', v_flag_kind,
    'profit_status', case when v_cost_minor is null then 'unknown' when v_sell_minor < v_cost_minor then 'loss' else 'positive' end,
    'cost_source_status', case when v_cost_minor is null then 'cost source missing' else 'complete' end,
    'margin_bp', v_margin_bp,
    'approval_policy_hook', 'staff_approvals',
    'existing_approval_id', v_app_id,
    'existing_approval_status', v_app_status,
    'requires_approval_review', (v_flagged and coalesce(v_app_status, '') <> 'approved'),
    'approval_modified', false
  );
end $function$;

revoke all on function public._pricing_eval_quote_loss_flag(text,uuid) from public, anon, authenticated;
grant execute on function public._pricing_eval_quote_loss_flag(text,uuid) to service_role;

CREATE OR REPLACE FUNCTION public.grant_rfq_trial_allowance(p_org_id uuid, p_allowance integer DEFAULT NULL::integer, p_tax_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_org public.organizations;
  v_existing public.rfq_trial_usage;
  v_allowance integer;
  v_reg_norm text;
  v_tax_norm text;
  v_name_norm text;
  v_country char(2);
  v_match_org uuid;
  v_match_reasons text[] := '{}'::text[];
  v_flag_id uuid;
  v_kyc_reg text;
begin
  if v_uid is not null and not (
    (public.is_staff() and not public.distributor_restricted() and (public.can('pricing', 'approve') or public.can('finance', 'approve') or public.can('customers', 'approve') or public.is_admin()))
    or p_org_id in (select public.my_org_ids())
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if p_allowance is not null and p_allowance < 0 then
    raise exception 'INVALID_ALLOWANCE: allowance must be >= 0' using errcode = 'P0001';
  end if;

  select * into v_org from public.organizations where id = p_org_id and archived_at is null for update;
  if v_org.id is null then
    raise exception 'NOT_FOUND: organization not found' using errcode = 'P0001';
  end if;
  if v_org.kyc_status <> 'verified'::public.kyc_status then
    raise exception 'KYC_NOT_VERIFIED: trial RFQ allowance is granted only after company verification' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('rfq_trial_grant:' || p_org_id::text));

  select * into v_existing from public.rfq_trial_usage where org_id = p_org_id for update;
  if v_existing.org_id is not null then
    insert into public.rfq_trial_history (org_id, event_type, ref_type, ref_id, detail, actor_id)
    values (
      p_org_id, 'service_reactivated', 'organization', p_org_id::text,
      jsonb_build_object('preserved_existing_trial', true, 'review_status', v_existing.review_status),
      v_uid
    );
    return jsonb_build_object(
      'granted', false,
      'already_granted', (v_existing.review_status in ('clear', 'cleared_by_staff')),
      'flagged_for_review', (v_existing.review_status = 'flagged_review'),
      'review_status', v_existing.review_status,
      'allowance_granted', v_existing.allowance_granted,
      'used_count', v_existing.used_count,
      'remaining_count', case
        when v_existing.review_status in ('clear', 'cleared_by_staff') and v_existing.allowance_granted is not null
        then greatest(0, v_existing.allowance_granted - v_existing.used_count)
        else 0
      end
    );
  end if;

  v_country := nullif(upper(btrim(coalesce(v_org.country, ''))), '')::char(2);

  -- Resolve configured allowance (all NULL/off by default unless explicitly configured)
  v_allowance := coalesce(
    p_allowance,
    (select srv.trial_allowance_lifetime from public.service_rate_versions srv
      where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, now(), false)
        and srv.service_code = 'rfq'
        and srv.rate_status <> 'DISABLED'
        and srv.trial_allowance_lifetime is not null
        and (srv.plan_code is null or srv.plan_code = public._pricing_org_active_plan(p_org_id))
        and (srv.country is null or srv.country = v_country)
        and srv.warehouse_code is null
        and (srv.division_code is null or srv.division_code = 'SRC')
      order by ((srv.plan_code is not null)::int * 2 + (srv.country is not null)::int) desc, srv.effective_from desc nulls last, srv.version desc limit 1),
    (select crv.rfq_trial_allowance_lifetime from public.commercial_rule_versions crv
      where public._pricing_is_row_effective(crv.status, crv.approved_by, crv.effective_from, crv.effective_to, now(), false)
        and crv.rfq_trial_allowance_lifetime is not null
      order by (crv.scope_key = 'default') desc, crv.effective_from desc nulls last, crv.version desc limit 1)
  );

  if v_allowance is null then
    return jsonb_build_object('granted', false, 'reason', 'ALLOWANCE_UNCONFIGURED');
  end if;

  select ks.registration_no into v_kyc_reg
    from public.kyc_submissions ks
   where ks.org_id = p_org_id and ks.status = 'verified'::public.kyc_status
   order by ks.reviewed_at desc nulls last, ks.created_at desc limit 1;

  v_reg_norm := public.normalize_identity_token(coalesce(v_org.registration_no, v_kyc_reg));
  v_tax_norm := public.normalize_identity_token(coalesce(p_tax_id, v_org.tax_id));
  v_name_norm := public.normalize_company_name(v_org.name);
  v_country := nullif(upper(btrim(coalesce(v_org.country, ''))), '')::char(2);

  -- Conservative duplicate check across other orgs that already hold a trial record (unless explicitly cleared)
  for v_match_org, v_match_reasons in
    select u2.org_id,
           array_remove(array[
             case when v_reg_norm is not null and u2.registration_no_norm = v_reg_norm
                       and (v_country is null or u2.country_norm is null or u2.country_norm = v_country)
                  then 'registration_no' end,
             case when v_tax_norm is not null and u2.tax_id_norm = v_tax_norm
                  then 'tax_id' end,
             case when v_name_norm is not null and length(v_name_norm) >= 3 and v_country is not null
                       and u2.company_name_norm = v_name_norm and u2.country_norm = v_country
                  then 'normalized_name_country' end
           ], null) as reasons
      from public.rfq_trial_usage u2
     where u2.org_id <> p_org_id
       and not exists (
         select 1 from public.trial_duplicate_flags tdf
          where tdf.org_id = p_org_id and tdf.matched_org_id = u2.org_id and tdf.status = 'approved_distinct'
       )
       and (
         (v_reg_norm is not null and u2.registration_no_norm = v_reg_norm and (v_country is null or u2.country_norm is null or u2.country_norm = v_country))
         or (v_tax_norm is not null and u2.tax_id_norm = v_tax_norm)
         or (v_name_norm is not null and length(v_name_norm) >= 3 and v_country is not null and u2.company_name_norm = v_name_norm and u2.country_norm = v_country)
       )
     order by u2.granted_at asc nulls last, u2.updated_at asc
     limit 1
  loop
    insert into public.trial_duplicate_flags (
      org_id, matched_org_id, match_reasons, registration_no_norm, tax_id_norm, company_name_norm, country_norm, status
    )
    values (
      p_org_id, v_match_org, v_match_reasons, v_reg_norm, v_tax_norm, v_name_norm, v_country, 'pending_review'
    )
    on conflict (org_id, matched_org_id) do update
      set match_reasons = excluded.match_reasons,
          status = 'pending_review',
          updated_at = now()
    returning id into v_flag_id;

    insert into public.rfq_trial_usage (
      org_id, allowance_granted, used_count, granted_at,
      registration_no_norm, tax_id_norm, company_name_norm, country_norm,
      review_status, duplicate_matched_org_id
    )
    values (
      p_org_id, 0, 0, null,
      v_reg_norm, v_tax_norm, v_name_norm, v_country,
      'flagged_review', v_match_org
    );

    insert into public.rfq_trial_history (org_id, event_type, ref_type, ref_id, detail, actor_id)
    values (
      p_org_id, 'flagged_duplicate', 'trial_duplicate_flag', v_flag_id::text,
      jsonb_build_object('matched_org_id', v_match_org, 'match_reasons', v_match_reasons),
      v_uid
    );

    perform public.staff_notify(
      null, 'finance', 'pricing.trial_duplicate_flagged',
      'Duplicate company trial allowance flagged for review',
      format('Organization %s matched an existing trial recipient (%s). Trial grant withheld pending review.', p_org_id::text, array_to_string(v_match_reasons, ', ')),
      '/admin/pricing/readiness', 'trial_duplicate_flag', v_flag_id::text, 'trial-dup:' || v_flag_id::text
    );

    perform public.write_audit(
      'pricing.trial_duplicate_flagged', 'trial_duplicate_flags', v_flag_id::text,
      jsonb_build_object('org_id', p_org_id, 'matched_org_id', v_match_org, 'match_reasons', v_match_reasons)
    );

    return jsonb_build_object(
      'granted', false,
      'already_granted', false,
      'flagged_for_review', true,
      'flag_id', v_flag_id,
      'matched_org_id', v_match_org,
      'match_reasons', v_match_reasons,
      'review_status', 'flagged_review'
    );
  end loop;

  insert into public.rfq_trial_usage (
    org_id, allowance_granted, used_count, granted_at,
    registration_no_norm, tax_id_norm, company_name_norm, country_norm, review_status
  )
  values (
    p_org_id, v_allowance, 0, now(),
    v_reg_norm, v_tax_norm, v_name_norm, v_country, 'clear'
  );

  insert into public.rfq_trial_history (org_id, event_type, ref_type, ref_id, detail, actor_id)
  values (
    p_org_id, 'granted', 'organization', p_org_id::text,
    jsonb_build_object('review_status', 'clear'), v_uid
  );

  perform public.write_audit(
    'pricing.trial_allowance_granted', 'rfq_trial_usage', p_org_id::text,
    jsonb_build_object('org_id', p_org_id, 'review_status', 'clear')
  );

  return jsonb_build_object(
    'granted', true,
    'already_granted', false,
    'flagged_for_review', false,
    'review_status', 'clear',
    'allowance_granted', v_allowance,
    'used_count', 0,
    'remaining_count', v_allowance
  );
end $function$;

revoke all on function public.grant_rfq_trial_allowance(uuid,integer,text) from public, anon;
grant execute on function public.grant_rfq_trial_allowance(uuid,integer,text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.decide_trial_duplicate_flag(p_flag_id uuid, p_approve_distinct boolean, p_note text, p_allowance integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_flag public.trial_duplicate_flags;
  v_allowance integer;
begin
  if v_uid is not null and not (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing', 'approve') or public.can('finance', 'approve') or public.is_admin())
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if v_uid is not null then
    perform public.require_step_up();
  end if;
  if v_note is null or length(v_note) < 5 then
    raise exception 'REASON_REQUIRED: review note must be at least 5 characters' using errcode = 'P0001';
  end if;

  select * into v_flag from public.trial_duplicate_flags where id = p_flag_id for update;
  if v_flag.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_flag.status <> 'pending_review' then
    raise exception 'INVALID_TRANSITION: flag is already %', v_flag.status using errcode = 'P0001';
  end if;

  if not coalesce(p_approve_distinct, false) then
    update public.trial_duplicate_flags
       set status = 'confirmed_duplicate', reviewed_by = v_uid, reviewed_at = now(), review_note = v_note, updated_at = now()
     where id = p_flag_id;
    update public.rfq_trial_usage
       set review_status = 'denied', updated_at = now()
     where org_id = v_flag.org_id;
    insert into public.rfq_trial_history (org_id, event_type, ref_type, ref_id, detail, actor_id)
    values (v_flag.org_id, 'review_denied', 'trial_duplicate_flag', p_flag_id::text, jsonb_build_object('note', v_note), v_uid);
    perform public.write_audit('pricing.trial_duplicate_confirmed', 'trial_duplicate_flags', p_flag_id::text, jsonb_build_object('org_id', v_flag.org_id));
    return jsonb_build_object('ok', true, 'status', 'confirmed_duplicate', 'granted', false);
  end if;

  v_allowance := coalesce(
    p_allowance,
    (select srv.trial_allowance_lifetime from public.service_rate_versions srv
      join public.organizations o on o.id = v_flag.org_id
      where public._pricing_is_row_effective(srv.status, srv.approved_by, srv.effective_from, srv.effective_to, now(), false)
        and srv.service_code = 'rfq'
        and srv.rate_status <> 'DISABLED'
        and srv.trial_allowance_lifetime is not null
        and (srv.plan_code is null or srv.plan_code = public._pricing_org_active_plan(v_flag.org_id))
        and (srv.country is null or srv.country = nullif(upper(btrim(coalesce(o.country, ''))), ''))
        and srv.warehouse_code is null
        and (srv.division_code is null or srv.division_code = 'SRC')
      order by ((srv.plan_code is not null)::int * 2 + (srv.country is not null)::int) desc, srv.effective_from desc nulls last, srv.version desc limit 1),
    (select crv.rfq_trial_allowance_lifetime from public.commercial_rule_versions crv
      where public._pricing_is_row_effective(crv.status, crv.approved_by, crv.effective_from, crv.effective_to, now(), false)
        and crv.rfq_trial_allowance_lifetime is not null
      order by (crv.scope_key = 'default') desc, crv.effective_from desc nulls last, crv.version desc limit 1)
  );
  if v_allowance is null then
    raise exception 'ALLOWANCE_UNCONFIGURED' using errcode = 'P0001';
  end if;

  update public.trial_duplicate_flags
     set status = 'approved_distinct', reviewed_by = v_uid, reviewed_at = now(), review_note = v_note, updated_at = now()
   where id = p_flag_id;
  update public.rfq_trial_usage
     set review_status = 'cleared_by_staff',
         allowance_granted = v_allowance,
         granted_at = coalesce(granted_at, now()),
         updated_at = now()
   where org_id = v_flag.org_id;
  insert into public.rfq_trial_history (org_id, event_type, ref_type, ref_id, detail, actor_id)
  values (v_flag.org_id, 'review_cleared', 'trial_duplicate_flag', p_flag_id::text, jsonb_build_object('note', v_note), v_uid);
  perform public.write_audit('pricing.trial_duplicate_cleared', 'trial_duplicate_flags', p_flag_id::text, jsonb_build_object('org_id', v_flag.org_id));

  return jsonb_build_object('ok', true, 'status', 'approved_distinct', 'granted', true, 'allowance_granted', v_allowance);
end $function$;

revoke all on function public.decide_trial_duplicate_flag(uuid,boolean,text,integer) from public, anon;
grant execute on function public.decide_trial_duplicate_flag(uuid,boolean,text,integer) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_configurable_billing_policy_rules()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row public.commercial_rule_versions;
begin
  if auth.uid() is not null and not (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.commercial_rule_versions
   where public._pricing_is_row_effective(status, approved_by, effective_from, effective_to, now(), false)
   order by (scope_key = 'default') desc, effective_from desc nulls last, version desc
   limit 1;

  return jsonb_build_object(
    'active_version_id', v_row.id,
    'disputed_rules_status', coalesce(v_row.disputed_rules_status, 'dormant'),
    'subscription_proration_rule', v_row.subscription_proration_rule,
    'subscription_downgrade_rule', v_row.subscription_downgrade_rule,
    'allowance_rollover_enabled', v_row.allowance_rollover_enabled,
    'allowance_rollover_cap', v_row.allowance_rollover_cap,
    'pool_rollover_rule', v_row.pool_rollover_rule,
    'rfq_fee_refund_rule', v_row.rfq_fee_refund_rule,
    'service_fee_refund_rule', v_row.service_fee_refund_rule,
    'subscription_refund_rule', v_row.subscription_refund_rule
  );
end $function$;

revoke all on function public.get_configurable_billing_policy_rules() from public, anon;
grant execute on function public.get_configurable_billing_policy_rules() to authenticated, service_role;

-- ───────────────────────── 4. One-Time Staging Test Fixture Cleanup ─────────────────────────
select public.pricing_close_test_fixture_rows();
