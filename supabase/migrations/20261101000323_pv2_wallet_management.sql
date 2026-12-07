-- 323 · Pricing v2 · PV2-B Wallet Management
-- Builds on migration 322 (billing_controls, billable_events, pay_event/refund_event, wallet_mandate_ok stub).
-- Does NOT modify any PV2-A function except replacing wallet_mandate_ok(uuid, text, text, bigint) as agreed.
-- Rule 5: zero existing RLS policies edited.
-- Migration-278: every function has explicit REVOKE/GRANT.
-- Migration-321: column defaults, CHECK constraints, and index expressions only use built-ins / authenticated-executable helpers.
--
-- Scope:
--   1. Consent/mandates: wallet_mandates + wallet_mandate_terms (all limits/terms NULLABLE, nothing seeded),
--      create_mandate, revoke_mandate, list_my_mandates, set_wallet_mandate_terms_requirement,
--      expire_wallet_mandates, real wallet_mandate_ok(uuid,text,text,bigint) + wallet_mandate_for_store_ok.
--   2. Available vs reserved balances (my_wallet_balances per currency, wallet_holds + escrow_holds separate,
--      never client-supplied org); hold lifecycle extensions (reserve_wallet_hold, capture_wallet_hold,
--      cancel_wallet_holds, release_hold, expire_holds) + pg_cron job 'octopus-expire-holds'.
--   3. Insufficient balance recovery options (wallet_payment_recovery_options, my_wallet_payment_options) —
--      awaiting_payment, no overdraft, no fallback.
--   4. Low-balance alerts (wallet_alert_settings NULLABLE = off, set_wallet_low_balance_threshold,
--      get_my_wallet_alert_settings, ledger_entries trigger firing notification rows once per crossing).
--   5. Failed payment recovery & duplicate detection (failed_charges, failed_charge_queue,
--      wallet_duplicate_detections, wallet_charge_billable_event, refund_wallet_billable_event,
--      retry_failed_charge — explicit retry only, never blind retry; detect_wallet_duplicates).
--   6. Transaction statements (my_wallet_statement, my_wallet_statement_summary — org-scoped,
--      linked document/reference/status/reason, opening/running/closing balance, no internal/margin leaks).
--   7. Daily reconciliation (wallet_reconciliation_runs, wallet_reconciliation_findings,
--      run_daily_wallet_reconciliation, run_payment_reconciliation integration, pg_cron 'octopus-wallet-reconciliation')
--      covering ledger vs accounting, hold: vs wallet_holds, hold_prot: vs escrow_holds,
--      billable_events vs journals, settlements, and duplicates (read-only, never auto-correcting).
--   8. Independent manual adjustment approval (wallet_adjustments + staff_approvals linkage,
--      request_wallet_adjustment, decide_wallet_adjustment — maker != checker, step-up 2FA,
--      linked journal, old/new audit on both steps).
--   9. Emergency stop: every new debit path honours billing_controls & wallet_enabled;
--      refunds, statements, history, hold release/expiry, credit adjustments, and mandate revocation still work.
--
-- Down: supabase/migrations/down/20261101000323_pv2_wallet_management.down.sql

-- ── 0. Membership & Internal Authorization Helpers ─────────────────────────────────────────────────────────────
create or replace function public._pv2_assert_org_owner_or_admin(p_org uuid)
returns uuid
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_role text;
begin
  if v_uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = 'P0001';
  end if;
  if p_org is null then
    raise exception 'NO_ORG' using errcode = 'P0001';
  end if;
  select m.member_role into v_role
    from public.org_members m
   where m.org_id = p_org
     and m.user_id = v_uid;
  if v_role is null then
    raise exception 'FORBIDDEN: not a member of this organization' using errcode = 'P0001';
  end if;
  if v_role not in ('owner', 'admin') then
    raise exception 'FORBIDDEN: organization owner or admin membership role required' using errcode = 'P0001';
  end if;
  return p_org;
end $function$;

revoke all on function public._pv2_assert_org_owner_or_admin(uuid) from public, anon, authenticated;
grant execute on function public._pv2_assert_org_owner_or_admin(uuid) to service_role;

create or replace function public._pv2_assert_org_member(p_org uuid)
returns uuid
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_SIGNED_IN' using errcode = 'P0001';
  end if;
  if p_org is null then
    raise exception 'NO_ORG' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.org_members m
     where m.org_id = p_org and m.user_id = v_uid
  ) then
    raise exception 'FORBIDDEN: not a member of this organization' using errcode = 'P0001';
  end if;
  return p_org;
end $function$;

revoke all on function public._pv2_assert_org_member(uuid) from public, anon, authenticated;
grant execute on function public._pv2_assert_org_member(uuid) to service_role;

-- ── 1. Consent / Mandates ──────────────────────────────────────────────────────────────────────────────────────
-- Optional per-service terms / price-version reference that mandates must match when set (0 rows seeded; NULL = unset).
create table if not exists public.wallet_mandate_terms (
  service_code text primary key check (length(btrim(service_code)) between 1 and 64),
  required_terms_version text check (required_terms_version is null or length(btrim(required_terms_version)) between 1 and 120),
  required_price_version text check (required_price_version is null or length(btrim(required_price_version)) between 1 and 120),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.wallet_mandate_terms enable row level security;
revoke all on table public.wallet_mandate_terms from public, anon, authenticated;
grant all on table public.wallet_mandate_terms to service_role;
grant select (service_code, required_terms_version, required_price_version, updated_at) on table public.wallet_mandate_terms to authenticated;

drop policy if exists wallet_mandate_terms_staff_read on public.wallet_mandate_terms;
create policy wallet_mandate_terms_staff_read on public.wallet_mandate_terms
  for select to authenticated
  using (public.is_staff() and (public.can('wallet', 'view') or public.can('finance', 'view')));

create table if not exists public.wallet_mandates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  currency char(3) not null check (currency in ('USD', 'CNY')),
  service_code text not null check (length(btrim(service_code)) between 1 and 64),
  store_connection_id uuid references public.store_connections(id) on delete set null,
  per_transaction_limit_minor bigint check (per_transaction_limit_minor is null or per_transaction_limit_minor >= 0),
  period_limit_minor bigint check (period_limit_minor is null or period_limit_minor >= 0),
  period text check (period is null or period in ('daily', 'weekly', 'monthly')),
  expires_at timestamptz,
  status text not null default 'active' check (status in ('active', 'revoked', 'expired')),
  accepted_by uuid not null references auth.users(id) on delete restrict,
  accepted_at timestamptz not null default now(),
  terms_version text not null check (length(btrim(terms_version)) between 1 and 120),
  terms_version_id uuid references public.terms_versions(id) on delete set null,
  approved_price_version text check (approved_price_version is null or length(btrim(approved_price_version)) between 1 and 120),
  mandate_version integer not null default 1 check (mandate_version >= 1),
  revoked_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz,
  revoke_reason text check (revoke_reason is null or length(btrim(revoke_reason)) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint wallet_mandates_period_required_check check (period_limit_minor is null or period is not null),
  constraint wallet_mandates_revoked_check check ((status = 'revoked') = (revoked_at is not null))
);

create unique index if not exists wallet_mandates_active_uidx
  on public.wallet_mandates (org_id, currency, service_code, coalesce(store_connection_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'active';
create index if not exists wallet_mandates_org_idx
  on public.wallet_mandates (org_id, service_code, status, created_at desc);

alter table public.wallet_mandates enable row level security;
revoke all on table public.wallet_mandates from public, anon, authenticated;
grant all on table public.wallet_mandates to service_role;
grant select (
  id, org_id, currency, service_code, store_connection_id,
  per_transaction_limit_minor, period_limit_minor, period, expires_at, status,
  accepted_by, accepted_at, terms_version, terms_version_id, approved_price_version,
  mandate_version, revoked_by, revoked_at, revoke_reason, created_at, updated_at
) on table public.wallet_mandates to authenticated;

drop policy if exists wallet_mandates_read on public.wallet_mandates;
create policy wallet_mandates_read on public.wallet_mandates
  for select to authenticated
  using (
    org_id in (select public.my_org_ids())
    or (public.is_staff() and (public.can('wallet', 'view') or public.can('finance', 'view')))
  );

-- Staff/admin RPC to pin or bump required terms/price version for auto-debit mandates (triggers NO debit).
create or replace function public.set_wallet_mandate_terms_requirement(
  p_service_code text,
  p_required_terms_version text default null,
  p_required_price_version text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role');
  v_svc text := nullif(btrim(coalesce(p_service_code, '')), '');
  v_terms text := nullif(btrim(coalesce(p_required_terms_version, '')), '');
  v_price text := nullif(btrim(coalesce(p_required_price_version, '')), '');
  v_old public.wallet_mandate_terms;
  v_new public.wallet_mandate_terms;
begin
  if v_role <> 'service_role' or auth.uid() is not null then
    if not (public.is_staff() and (public.can('wallet', 'edit') or public.can('finance', 'approve') or public.is_admin())) then
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;
    perform public.require_step_up();
  end if;
  if v_svc is null then
    raise exception 'INVALID_INPUT: service_code is required' using errcode = 'P0001';
  end if;

  select * into v_old from public.wallet_mandate_terms where service_code = v_svc for update;

  insert into public.wallet_mandate_terms (service_code, required_terms_version, required_price_version, updated_by, updated_at)
  values (v_svc, v_terms, v_price, auth.uid(), now())
  on conflict (service_code) do update set
    required_terms_version = excluded.required_terms_version,
    required_price_version = excluded.required_price_version,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at
  returning * into v_new;

  perform public.audit(
    'wallet.mandate_terms_requirement_set',
    null,
    v_svc,
    'wallet_mandate_terms',
    v_svc,
    case when v_old.service_code is null then null else jsonb_build_object(
      'required_terms_version', v_old.required_terms_version,
      'required_price_version', v_old.required_price_version
    ) end,
    jsonb_build_object(
      'required_terms_version', v_new.required_terms_version,
      'required_price_version', v_new.required_price_version
    )
  );

  return jsonb_build_object(
    'ok', true,
    'service_code', v_new.service_code,
    'required_terms_version', v_new.required_terms_version,
    'required_price_version', v_new.required_price_version,
    'updated_at', v_new.updated_at
  );
end $function$;

revoke all on function public.set_wallet_mandate_terms_requirement(text, text, text) from public, anon;
grant execute on function public.set_wallet_mandate_terms_requirement(text, text, text) to authenticated, service_role;

create or replace function public.create_mandate(
  p_service_code text,
  p_currency text,
  p_terms_version text,
  p_accepted_terms boolean,
  p_per_transaction_limit_minor bigint default null,
  p_period_limit_minor bigint default null,
  p_period text default null,
  p_expires_at timestamptz default null,
  p_store_connection_id uuid default null,
  p_approved_price_version text default null,
  p_org_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_cur text := upper(btrim(coalesce(p_currency, '')));
  v_svc text := nullif(btrim(coalesce(p_service_code, '')), '');
  v_terms text := nullif(btrim(coalesce(p_terms_version, '')), '');
  v_price_ver text := nullif(btrim(coalesce(p_approved_price_version, '')), '');
  v_period text := nullif(lower(btrim(coalesce(p_period, ''))), '');
  v_terms_id uuid := null;
  v_pol public.wallet_mandate_terms;
  v_prev public.wallet_mandates;
  v_ver integer;
  v_m public.wallet_mandates;
begin
  v_org := public._pv2_assert_org_owner_or_admin(coalesce(p_org_id, public.my_org_id()));

  if not exists (select 1 from public.organizations where id = v_org and archived_at is null) then
    raise exception 'NO_ORG' using errcode = 'P0001';
  end if;
  if v_svc is null then
    raise exception 'SERVICE_REQUIRED' using errcode = 'P0001';
  end if;
  if v_cur not in ('USD', 'CNY') then
    raise exception 'UNSUPPORTED_CURRENCY: %', v_cur using errcode = 'P0001';
  end if;
  if p_accepted_terms is distinct from true then
    raise exception 'TERMS_ACCEPTANCE_REQUIRED: explicit acceptance of terms_version is required' using errcode = 'P0001';
  end if;
  if v_terms is null then
    raise exception 'TERMS_VERSION_REQUIRED' using errcode = 'P0001';
  end if;
  if p_per_transaction_limit_minor is not null and p_per_transaction_limit_minor < 0 then
    raise exception 'INVALID_LIMIT: per_transaction_limit_minor cannot be negative' using errcode = 'P0001';
  end if;
  if p_period_limit_minor is not null and p_period_limit_minor < 0 then
    raise exception 'INVALID_LIMIT: period_limit_minor cannot be negative' using errcode = 'P0001';
  end if;
  if p_period is not null and v_period not in ('daily', 'weekly', 'monthly') then
    raise exception 'INVALID_PERIOD: must be daily, weekly, or monthly' using errcode = 'P0001';
  end if;
  if p_period_limit_minor is not null and v_period is null then
    raise exception 'PERIOD_REQUIRED: period is required when period_limit_minor is set' using errcode = 'P0001';
  end if;
  if p_expires_at is not null and p_expires_at <= now() then
    raise exception 'INVALID_EXPIRY: expires_at must be in the future' using errcode = 'P0001';
  end if;

  if p_store_connection_id is not null then
    if not exists (
      select 1 from public.store_connections sc
       where sc.id = p_store_connection_id and sc.org_id = v_org
    ) then
      raise exception 'STORE_CONNECTION_NOT_FOUND' using errcode = 'P0001';
    end if;
  end if;

  -- If the version string matches terms_versions, verify at least one matching row is currently published
  if exists (select 1 from public.terms_versions tv where tv.version = v_terms) then
    select tv.id into v_terms_id
      from public.terms_versions tv
     where tv.version = v_terms and tv.status = 'published'
     order by tv.published_at desc nulls last, tv.created_at desc
     limit 1;
    if v_terms_id is null then
      raise exception 'TERMS_NOT_PUBLISHED: terms version % is no longer published', v_terms using errcode = 'P0001';
    end if;
  end if;

  -- Verify configured policy requirements (when set)
  select * into v_pol
    from public.wallet_mandate_terms t
   where t.service_code in (v_svc, '*')
   order by (t.service_code = v_svc) desc
   limit 1;

  if v_pol.service_code is not null then
    if v_pol.required_terms_version is not null and v_terms is distinct from v_pol.required_terms_version then
      raise exception 'TERMS_VERSION_MISMATCH: expected %', v_pol.required_terms_version using errcode = 'P0001';
    end if;
    if v_pol.required_price_version is not null and v_price_ver is distinct from v_pol.required_price_version then
      raise exception 'PRICE_VERSION_CONSENT_REQUIRED: expected price version %', v_pol.required_price_version using errcode = 'P0001';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('mandate:' || v_org::text || ':' || v_cur || ':' || v_svc));

  select * into v_prev
    from public.wallet_mandates
   where org_id = v_org
     and currency = v_cur::bpchar
     and service_code = v_svc
     and store_connection_id is not distinct from p_store_connection_id
     and status = 'active'
   for update;

  if v_prev.id is not null then
    update public.wallet_mandates
       set status = 'revoked',
           revoked_by = v_uid,
           revoked_at = now(),
           revoke_reason = 'superseded_by_new_mandate',
           updated_at = now()
     where id = v_prev.id;
  end if;

  select coalesce(max(mandate_version), 0) + 1
    into v_ver
    from public.wallet_mandates
   where org_id = v_org
     and currency = v_cur::bpchar
     and service_code = v_svc
     and store_connection_id is not distinct from p_store_connection_id;

  insert into public.wallet_mandates (
    org_id, currency, service_code, store_connection_id,
    per_transaction_limit_minor, period_limit_minor, period, expires_at,
    status, accepted_by, accepted_at, terms_version, terms_version_id,
    approved_price_version, mandate_version
  )
  values (
    v_org, v_cur::bpchar, v_svc, p_store_connection_id,
    p_per_transaction_limit_minor, p_period_limit_minor, v_period, p_expires_at,
    'active', v_uid, now(), v_terms, v_terms_id,
    v_price_ver, v_ver
  )
  returning * into v_m;

  perform public.audit(
    'wallet.mandate_created',
    v_org,
    v_svc,
    'wallet_mandate',
    v_m.id::text,
    case when v_prev.id is null then null else jsonb_build_object(
      'mandate_id', v_prev.id,
      'mandate_version', v_prev.mandate_version,
      'status', 'revoked',
      'terms_version', v_prev.terms_version,
      'approved_price_version', v_prev.approved_price_version
    ) end,
    jsonb_build_object(
      'mandate_id', v_m.id,
      'mandate_version', v_m.mandate_version,
      'currency', trim(v_m.currency),
      'service_code', v_m.service_code,
      'store_connection_id', v_m.store_connection_id,
      'per_transaction_limit_minor', v_m.per_transaction_limit_minor,
      'period_limit_minor', v_m.period_limit_minor,
      'period', v_m.period,
      'expires_at', v_m.expires_at,
      'terms_version', v_m.terms_version,
      'approved_price_version', v_m.approved_price_version
    )
  );

  return jsonb_build_object(
    'ok', true,
    'id', v_m.id,
    'org_id', v_m.org_id,
    'currency', trim(v_m.currency),
    'service_code', v_m.service_code,
    'store_connection_id', v_m.store_connection_id,
    'per_transaction_limit_minor', v_m.per_transaction_limit_minor,
    'period_limit_minor', v_m.period_limit_minor,
    'period', v_m.period,
    'expires_at', v_m.expires_at,
    'status', v_m.status,
    'terms_version', v_m.terms_version,
    'approved_price_version', v_m.approved_price_version,
    'mandate_version', v_m.mandate_version,
    'accepted_by', v_m.accepted_by,
    'accepted_at', v_m.accepted_at
  );
end $function$;

revoke all on function public.create_mandate(text, text, text, boolean, bigint, bigint, text, timestamptz, uuid, text, uuid) from public, anon;
grant execute on function public.create_mandate(text, text, text, boolean, bigint, bigint, text, timestamptz, uuid, text, uuid) to authenticated, service_role;

-- Mandate revocation ALWAYS works even when emergency stop / wallet_enabled=false is active.
create or replace function public.revoke_mandate(
  p_mandate_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_m public.wallet_mandates;
  v_after public.wallet_mandates;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if p_mandate_id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  select * into v_m from public.wallet_mandates where id = p_mandate_id for update;
  if v_m.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  perform public._pv2_assert_org_owner_or_admin(v_m.org_id);

  if v_m.status = 'revoked' then
    return jsonb_build_object(
      'ok', true,
      'id', v_m.id,
      'status', v_m.status,
      'revoked_at', v_m.revoked_at,
      'revoked_by', v_m.revoked_by,
      'already_revoked', true
    );
  end if;

  update public.wallet_mandates
     set status = 'revoked',
         revoked_by = v_uid,
         revoked_at = now(),
         revoke_reason = coalesce(v_reason, 'revoked_by_customer'),
         updated_at = now()
   where id = v_m.id
   returning * into v_after;

  perform public.audit(
    'wallet.mandate_revoked',
    v_after.org_id,
    v_after.service_code,
    'wallet_mandate',
    v_after.id::text,
    jsonb_build_object('status', v_m.status, 'mandate_version', v_m.mandate_version),
    jsonb_build_object('status', v_after.status, 'revoked_at', v_after.revoked_at, 'reason', v_after.revoke_reason)
  );

  return jsonb_build_object(
    'ok', true,
    'id', v_after.id,
    'status', v_after.status,
    'revoked_at', v_after.revoked_at,
    'revoked_by', v_after.revoked_by,
    'already_revoked', false
  );
end $function$;

revoke all on function public.revoke_mandate(uuid, text) from public, anon;
grant execute on function public.revoke_mandate(uuid, text) to authenticated, service_role;

create or replace function public.list_my_mandates(
  p_service_code text default null,
  p_status text default null,
  p_org_id uuid default null
)
returns table (
  id uuid,
  org_id uuid,
  currency char(3),
  service_code text,
  store_connection_id uuid,
  per_transaction_limit_minor bigint,
  period_limit_minor bigint,
  period text,
  expires_at timestamptz,
  status text,
  effective_status text,
  needs_reconsent boolean,
  terms_version text,
  approved_price_version text,
  mandate_version integer,
  accepted_by uuid,
  accepted_at timestamptz,
  revoked_by uuid,
  revoked_at timestamptz,
  revoke_reason text
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_org uuid;
  v_svc text := nullif(btrim(coalesce(p_service_code, '')), '');
  v_st text := nullif(lower(btrim(coalesce(p_status, ''))), '');
begin
  v_org := public._pv2_assert_org_member(coalesce(p_org_id, public.my_org_id()));

  return query
  select m.id,
         m.org_id,
         m.currency,
         m.service_code,
         m.store_connection_id,
         m.per_transaction_limit_minor,
         m.period_limit_minor,
         m.period,
         m.expires_at,
         m.status,
         case
           when m.status = 'active' and m.expires_at is not null and m.expires_at <= now() then 'expired'
           else m.status
         end as effective_status,
         (
           (m.terms_version_id is not null and not exists (
             select 1 from public.terms_versions tv where tv.id = m.terms_version_id and tv.status = 'published'
           ))
           or exists (
             select 1 from public.wallet_mandate_terms t
              where t.service_code in (m.service_code, '*')
                and (
                  (t.required_terms_version is not null and m.terms_version is distinct from t.required_terms_version)
                  or (t.required_price_version is not null and m.approved_price_version is distinct from t.required_price_version)
                )
           )
         ) as needs_reconsent,
         m.terms_version,
         m.approved_price_version,
         m.mandate_version,
         m.accepted_by,
         m.accepted_at,
         m.revoked_by,
         m.revoked_at,
         m.revoke_reason
    from public.wallet_mandates m
   where m.org_id = v_org
     and (v_svc is null or m.service_code = v_svc)
     and (v_st is null or m.status = v_st)
   order by m.created_at desc, m.mandate_version desc;
end $function$;

revoke all on function public.list_my_mandates(text, text, uuid) from public, anon;
grant execute on function public.list_my_mandates(text, text, uuid) to authenticated, service_role;

create or replace function public.expire_wallet_mandates()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_cnt integer := 0;
begin
  with upd as (
    update public.wallet_mandates
       set status = 'expired',
           updated_at = now()
     where status = 'active'
       and expires_at is not null
       and expires_at <= now()
    returning id, org_id, service_code, mandate_version
  )
  select count(*) into v_cnt from upd;
  return v_cnt;
end $function$;

revoke all on function public.expire_wallet_mandates() from public, anon, authenticated;
grant execute on function public.expire_wallet_mandates() to service_role;

create or replace function public.wallet_mandate_for_store_ok(
  p_org uuid,
  p_currency text,
  p_service_code text,
  p_amount_minor bigint,
  p_store_connection_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_cur text := upper(btrim(coalesce(p_currency, '')));
  v_svc text := nullif(btrim(coalesce(p_service_code, '')), '');
  m public.wallet_mandates;
  pol public.wallet_mandate_terms;
  v_period_start timestamptz;
  v_spent bigint := 0;
begin
  if p_org is null or v_svc is null or v_cur not in ('USD', 'CNY') then
    return false;
  end if;
  if p_amount_minor is null or p_amount_minor <= 0 then
    return false;
  end if;

  select * into m
    from public.wallet_mandates wm
   where wm.org_id = p_org
     and wm.currency = v_cur::bpchar
     and wm.service_code = v_svc
     and (
       (p_store_connection_id is not null and (wm.store_connection_id = p_store_connection_id or wm.store_connection_id is null))
       or (p_store_connection_id is null and wm.store_connection_id is null)
     )
     and wm.status = 'active'
     and (wm.expires_at is null or wm.expires_at > now())
   order by (wm.store_connection_id is not distinct from p_store_connection_id) desc, wm.mandate_version desc, wm.created_at desc
   limit 1;

  if m.id is null then
    return false;
  end if;

  -- Check terms version still published if linked
  if m.terms_version_id is not null then
    if not exists (
      select 1 from public.terms_versions tv
       where tv.id = m.terms_version_id and tv.status = 'published'
    ) then
      return false;
    end if;
  end if;

  -- Check configured terms/price version reference; any change outside approved terms requires renewed consent
  select * into pol
    from public.wallet_mandate_terms t
   where t.service_code in (v_svc, '*')
   order by (t.service_code = v_svc) desc
   limit 1;

  if pol.service_code is not null then
    if pol.required_terms_version is not null and m.terms_version is distinct from pol.required_terms_version then
      return false;
    end if;
    if pol.required_price_version is not null and m.approved_price_version is distinct from pol.required_price_version then
      return false;
    end if;
  end if;

  -- Per-transaction limit (NULL = no limit configured)
  if m.per_transaction_limit_minor is not null and p_amount_minor > m.per_transaction_limit_minor then
    return false;
  end if;

  -- Period limit (NULL = no limit configured; counts captured events in the current UTC period)
  if m.period_limit_minor is not null then
    v_period_start := case m.period
      when 'daily'   then date_trunc('day',   now() at time zone 'UTC') at time zone 'UTC'
      when 'weekly'  then date_trunc('week',  now() at time zone 'UTC') at time zone 'UTC'
      when 'monthly' then date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
      else null
    end;
    if v_period_start is null then
      return false;
    end if;

    select coalesce(sum(be.amount_minor), 0)::bigint
      into v_spent
      from public.billable_events be
     where be.org_id = p_org
       and upper(trim(be.currency)) = v_cur
       and be.service_code = v_svc
       and be.status in ('captured', 'refunded')
       and be.amount_minor is not null
       and be.created_at >= v_period_start;

    if v_spent + p_amount_minor > m.period_limit_minor then
      return false;
    end if;
  end if;

  return true;
end $function$;

revoke all on function public.wallet_mandate_for_store_ok(uuid, text, text, bigint, uuid) from public, anon, authenticated;
grant execute on function public.wallet_mandate_for_store_ok(uuid, text, text, bigint, uuid) to service_role;

-- Replace PV2-A stub wallet_mandate_ok(uuid, text, text, bigint) keeping exact signature & service_role-only ACL.
create or replace function public.wallet_mandate_ok(
  p_org uuid,
  p_currency text,
  p_service_code text,
  p_amount_minor bigint
)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select public.wallet_mandate_for_store_ok(p_org, p_currency, p_service_code, p_amount_minor, null::uuid);
$function$;

revoke all on function public.wallet_mandate_ok(uuid, text, text, bigint) from public, anon, authenticated;
grant execute on function public.wallet_mandate_ok(uuid, text, text, bigint) to service_role;

-- ── 2. Available vs Reserved Balances & Hold Lifecycle + Scheduled Expiry ──────────────────────────────────────
-- Customer-safe RPC returning available, reserved (wallet_holds + escrow_holds shown separately), total, per currency.
-- Never accepts a client-supplied org parameter.
create or replace function public.my_wallet_balances()
returns table (
  currency text,
  available_minor bigint,
  wallet_holds_minor bigint,
  escrow_holds_minor bigint,
  reserved_minor bigint,
  total_minor bigint,
  pending_transfers_minor bigint
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_org uuid;
begin
  v_org := public._pv2_assert_org_member(public.my_org_id());

  return query
  with currencies as (
    select upper(trim(public.current_platform_currency())) as cur
    union
    select upper(trim(la.currency))
      from public.ledger_accounts la
     where la.org_id = v_org
       and (la.code like 'wallet:%' or la.code like 'hold:%' or la.code like 'hold_prot:%')
    union
    select upper(trim(wh.currency))
      from public.wallet_holds wh
     where wh.org_id = v_org and wh.status = 'open'
    union
    select upper(trim(eh.currency))
      from public.escrow_holds eh
     where eh.org_id = v_org and eh.status in ('held', 'partially_released', 'disputed')
    union
    select upper(trim(wt.currency))
      from public.wallet_topups wt
     where wt.org_id = v_org and wt.status = 'pending'
  ),
  calc as (
    select c.cur as currency,
           public.wallet_available(v_org, c.cur) as available_minor,
           coalesce((
             select sum(wh.amount_cents)
               from public.wallet_holds wh
              where wh.org_id = v_org
                and upper(trim(wh.currency)) = c.cur
                and wh.status = 'open'
           ), 0)::bigint as wallet_holds_minor,
           coalesce((
             select sum(eh.amount_cents - eh.released_cents - eh.refunded_cents)
               from public.escrow_holds eh
              where eh.org_id = v_org
                and upper(trim(eh.currency)) = c.cur
                and eh.status in ('held', 'partially_released', 'disputed')
           ), 0)::bigint as escrow_holds_minor,
           coalesce((
             select sum(wt.amount_cents)
               from public.wallet_topups wt
              where wt.org_id = v_org
                and upper(trim(wt.currency)) = c.cur
                and wt.status = 'pending'
           ), 0)::bigint as pending_transfers_minor
      from currencies c
     where c.cur in ('USD', 'CNY')
  )
  select calc.currency,
         calc.available_minor,
         calc.wallet_holds_minor,
         calc.escrow_holds_minor,
         (calc.wallet_holds_minor + calc.escrow_holds_minor)::bigint as reserved_minor,
         (calc.available_minor + calc.wallet_holds_minor + calc.escrow_holds_minor)::bigint as total_minor,
         calc.pending_transfers_minor
    from calc
   order by calc.currency;
end $function$;

revoke all on function public.my_wallet_balances() from public, anon;
grant execute on function public.my_wallet_balances() to authenticated, service_role;

-- Extend wallet_holds safely without breaking existing column-level grants or PV2-A's place_hold/capture_hold.
alter table public.wallet_holds
  add column if not exists billable_event_id uuid references public.billable_events(id) on delete set null,
  add column if not exists release_reason text,
  add column if not exists updated_at timestamptz not null default now();

grant select (release_reason, updated_at) on table public.wallet_holds to authenticated;

create or replace function public.reserve_wallet_hold(
  p_org uuid,
  p_amount_minor bigint,
  p_currency text,
  p_service text,
  p_ref_type text,
  p_ref_id text,
  p_expires_at timestamptz default null,
  p_billable_event_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_cur text := upper(btrim(coalesce(p_currency, public.current_platform_currency())));
  v_svc text := lower(btrim(coalesce(p_service, '')));
  v_ref_type text := nullif(btrim(coalesce(p_ref_type, '')), '');
  v_ref_id text := nullif(btrim(coalesce(p_ref_id, '')), '');
  h public.wallet_holds;
  v_id uuid;
  v_avail bigint;
  v_j uuid;
begin
  if p_org is null then raise exception 'NO_ORG' using errcode = 'P0001'; end if;
  if p_amount_minor is null or p_amount_minor <= 0 then raise exception 'INVALID_AMOUNT' using errcode = 'P0001'; end if;
  if v_cur not in ('USD', 'CNY') then raise exception 'UNSUPPORTED_CURRENCY: %', v_cur using errcode = 'P0001'; end if;
  if v_svc not in ('sourcing', 'dropship', 'warehouse', 'brand') then raise exception 'INVALID_SERVICE: %', v_svc using errcode = 'P0001'; end if;
  if v_ref_type is null or v_ref_id is null then raise exception 'REF_REQUIRED' using errcode = 'P0001'; end if;
  if p_expires_at is not null and p_expires_at <= now() then raise exception 'INVALID_EXPIRY' using errcode = 'P0001'; end if;

  perform pg_advisory_xact_lock(hashtext(public.acct_code('wallet:' || p_org::text, v_cur)));

  select * into h
    from public.wallet_holds
   where service = v_svc and ref_type = v_ref_type and ref_id = v_ref_id
   for update;

  if h.id is not null then
    if h.org_id <> p_org or upper(trim(h.currency)) <> v_cur or h.amount_cents <> p_amount_minor then
      raise exception 'HOLD_REF_CONFLICT: hold reference already exists with different parameters' using errcode = 'P0001';
    end if;
    return jsonb_build_object(
      'ok', true, 'replayed', true, 'hold_id', h.id, 'status', h.status,
      'amount_minor', h.amount_cents, 'currency', trim(h.currency), 'expires_at', h.expires_at
    );
  end if;

  perform public.assert_wallet_debit_allowed();

  v_avail := public.wallet_available(p_org, v_cur);
  if v_avail < p_amount_minor then
    raise exception 'WALLET_INSUFFICIENT: available % needed % %', v_avail, p_amount_minor, v_cur using errcode = 'P0001';
  end if;

  insert into public.wallet_holds (
    org_id, amount_cents, currency, service, ref_type, ref_id, expires_at, billable_event_id, created_by, updated_at
  )
  values (
    p_org, p_amount_minor, v_cur::bpchar, v_svc, v_ref_type, v_ref_id, p_expires_at, p_billable_event_id, auth.uid(), now()
  )
  returning id into v_id;

  v_j := public.post_journal(
    'Hold · ' || public.hold_subject(v_svc, v_ref_type, v_ref_id),
    jsonb_build_array(
      jsonb_build_object('account', public.wallet_account(p_org, v_cur), 'debit', p_amount_minor, 'credit', 0, 'org', p_org),
      jsonb_build_object('account', public.hold_account(p_org, v_cur), 'debit', 0, 'credit', p_amount_minor, 'org', p_org)
    ),
    'hold:' || v_id, 'hold', 'wallet_hold', v_id
  );

  perform public.audit(
    'wallet.hold', p_org, v_svc, v_ref_type, v_ref_id, null,
    jsonb_build_object('hold_id', v_id, 'amount_cents', p_amount_minor, 'currency', v_cur, 'expires_at', p_expires_at)
  );

  return jsonb_build_object(
    'ok', true, 'replayed', false, 'hold_id', v_id, 'status', 'open',
    'amount_minor', p_amount_minor, 'currency', v_cur, 'expires_at', p_expires_at, 'journal_id', v_j
  );
end $function$;

revoke all on function public.reserve_wallet_hold(uuid, bigint, text, text, text, text, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.reserve_wallet_hold(uuid, bigint, text, text, text, text, timestamptz, uuid) to service_role;

create or replace function public.capture_wallet_hold(
  p_hold uuid,
  p_stream text default null,
  p_amount_minor bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  h public.wallet_holds;
  v_amt bigint;
  v_stream text;
  v_j uuid;
begin
  select * into h from public.wallet_holds where id = p_hold for update;
  if h.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  if h.status = 'captured' then
    if p_amount_minor is not null and p_amount_minor <> h.captured_cents then
      raise exception 'HOLD_ALREADY_CAPTURED: hold % already captured for %', p_hold, h.captured_cents using errcode = 'P0001';
    end if;
    return jsonb_build_object(
      'ok', true, 'replayed', true, 'hold_id', h.id, 'status', h.status,
      'captured_minor', h.captured_cents, 'released_minor', h.amount_cents - h.captured_cents,
      'currency', trim(h.currency)
    );
  end if;

  if h.status <> 'open' then
    raise exception 'HOLD_NOT_OPEN: status is %', h.status using errcode = 'P0001';
  end if;
  if h.expires_at is not null and h.expires_at <= now() then
    raise exception 'HOLD_EXPIRED: hold % expired at %', p_hold, h.expires_at using errcode = 'P0001';
  end if;
  if not public.billing_new_debits_enabled() then
    raise exception 'DEBITS_PAUSED: New wallet debits, holds, and captures are temporarily paused.' using errcode = 'P0001';
  end if;

  v_amt := coalesce(p_amount_minor, h.amount_cents);
  if v_amt is null or v_amt <= 0 or v_amt > h.amount_cents then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001';
  end if;
  v_stream := coalesce(nullif(btrim(coalesce(p_stream, '')), ''), h.service);

  perform pg_advisory_xact_lock(hashtext(public.acct_code('wallet:' || h.org_id::text, trim(h.currency))));

  v_j := public.post_journal(
    'Charged · ' || public.hold_subject(h.service, h.ref_type, h.ref_id),
    jsonb_build_array(
      jsonb_build_object('account', public.hold_account(h.org_id, trim(h.currency)), 'debit', h.amount_cents, 'credit', 0, 'org', h.org_id),
      jsonb_build_object('account', public.revenue_account(v_stream, trim(h.currency)), 'debit', 0, 'credit', v_amt),
      jsonb_build_object('account', public.wallet_account(h.org_id, trim(h.currency)), 'debit', 0, 'credit', h.amount_cents - v_amt, 'org', h.org_id)
    ) - (case when h.amount_cents = v_amt then 2 else 99 end),
    'capture:' || p_hold, v_stream, 'wallet_hold', p_hold
  );

  update public.wallet_holds
     set status = 'captured',
         captured_cents = v_amt,
         stream = v_stream,
         closed_at = now(),
         updated_at = now()
   where id = p_hold;

  if h.billable_event_id is not null then
    update public.billable_events
       set amount_minor = v_amt,
           status = 'captured',
           journal_id = coalesce(journal_id, v_j),
           updated_at = now()
     where id = h.billable_event_id;
  end if;

  perform public.audit(
    'wallet.capture', h.org_id, h.service, h.ref_type, h.ref_id,
    jsonb_build_object('status', 'open'),
    jsonb_build_object('hold_id', p_hold, 'captured_cents', v_amt, 'released_cents', h.amount_cents - v_amt)
  );

  return jsonb_build_object(
    'ok', true, 'replayed', false, 'hold_id', h.id, 'status', 'captured',
    'captured_minor', v_amt, 'released_minor', h.amount_cents - v_amt,
    'currency', trim(h.currency), 'journal_id', v_j
  );
end $function$;

revoke all on function public.capture_wallet_hold(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.capture_wallet_hold(uuid, text, bigint) to service_role;

-- Update release_hold (untouched by 322): preserves emergency-stop compatibility and records release_reason + updated_at.
create or replace function public.release_hold(
  p_hold uuid,
  p_reason text default null,
  p_expired boolean default false
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  h public.wallet_holds;
begin
  select * into h from public.wallet_holds where id = p_hold for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  if h.status in ('released', 'expired') then return; end if;
  if h.status <> 'open' then raise exception 'HOLD_NOT_OPEN'; end if;
  perform public.post_journal(
    'Released · ' || public.hold_subject(h.service, h.ref_type, h.ref_id),
    jsonb_build_array(
      jsonb_build_object('account', public.hold_account(h.org_id, h.currency), 'debit', h.amount_cents, 'credit', 0, 'org', h.org_id),
      jsonb_build_object('account', public.wallet_account(h.org_id, h.currency), 'debit', 0, 'credit', h.amount_cents, 'org', h.org_id)
    ),
    'release:' || p_hold, 'hold', 'wallet_hold', p_hold
  );
  update public.wallet_holds
     set status = case when p_expired then 'expired' else 'released' end,
         release_reason = nullif(btrim(coalesce(p_reason, '')), ''),
         closed_at = now(),
         updated_at = now()
   where id = p_hold;
  if h.billable_event_id is not null then
    update public.billable_events
       set status = 'released',
           updated_at = now()
     where id = h.billable_event_id and status = 'pending';
  end if;
  perform public.audit(
    case when p_expired then 'wallet.hold_expired' else 'wallet.release' end,
    h.org_id, h.service, h.ref_type, h.ref_id,
    jsonb_build_object('status', 'open'),
    jsonb_build_object('hold_id', p_hold, 'amount_cents', h.amount_cents, 'reason', p_reason)
  );
end $function$;

revoke all on function public.release_hold(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.release_hold(uuid, text, boolean) to service_role;

-- Cancellation helper releasing unused open holds for a reference (works during emergency stop).
create or replace function public.cancel_wallet_holds(
  p_org uuid,
  p_service text,
  p_ref_type text,
  p_ref_id text,
  p_reason text default 'cancelled'
)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r record;
  n integer := 0;
begin
  if p_org is null then raise exception 'NO_ORG' using errcode = 'P0001'; end if;
  for r in
    select id
      from public.wallet_holds
     where org_id = p_org
       and service = p_service
       and ref_type = p_ref_type
       and ref_id = p_ref_id
       and status = 'open'
     for update skip locked
  loop
    perform public.release_hold(r.id, coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'cancelled'), false);
    n := n + 1;
  end loop;
  return n;
end $function$;

revoke all on function public.cancel_wallet_holds(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.cancel_wallet_holds(uuid, text, text, text, text) to service_role;

-- expire_holds (untouched by 322): ONLY expires holds with expires_at <= now(), safe under concurrency.
create or replace function public.expire_holds()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r record;
  n integer := 0;
begin
  for r in
    select id
      from public.wallet_holds
     where status = 'open'
       and expires_at is not null
       and expires_at <= now()
     order by expires_at asc
     for update skip locked
  loop
    perform public.release_hold(r.id, 'expired', true);
    n := n + 1;
  end loop;
  return n;
end $function$;

revoke all on function public.expire_holds() from public, anon, authenticated;
grant execute on function public.expire_holds() to service_role;

do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-expire-holds') then
      perform cron.unschedule('octopus-expire-holds');
    end if;
    perform cron.schedule('octopus-expire-holds', '*/5 * * * *', 'select public.expire_holds()');
  end if;
end $$;

-- ── 3. Insufficient Balance Handling + Failed Payment Recovery + Duplicate Detection ───────────────────────────
create or replace function public.wallet_payment_recovery_options(
  p_org uuid,
  p_currency text default null,
  p_needed_minor bigint default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_cur text := upper(btrim(coalesce(p_currency, public.current_platform_currency())));
  v_avail bigint := 0;
  v_shortfall bigint := null;
  v_wallet_on boolean := public.setting_bool('wallet_enabled');
  v_debits_on boolean := public.billing_new_debits_enabled();
  v_opts jsonb := '[]'::jsonb;
  v_providers jsonb;
begin
  if p_org is not null and v_cur in ('USD', 'CNY') then
    v_avail := public.wallet_available(p_org, v_cur);
  end if;
  if p_needed_minor is not null and p_needed_minor >= 0 then
    v_shortfall := greatest(0::bigint, p_needed_minor - v_avail);
  end if;

  v_opts := v_opts || jsonb_build_array(
    jsonb_build_object(
      'method', 'wallet_topup',
      'label', 'Top up wallet via bank transfer',
      'url', '/account/wallet#add-funds',
      'currency', v_cur,
      'enabled', v_wallet_on
    ),
    jsonb_build_object(
      'method', 'bank_transfer',
      'label', 'Pay manually by bank transfer',
      'url', '/account/invoices',
      'currency', v_cur,
      'enabled', true
    )
  );

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'method', 'online_checkout',
      'provider', pps.provider,
      'label', 'Pay online (' || initcap(pps.provider) || ')',
      'currency', v_cur,
      'enabled', true
    ) order by pps.provider
  ), '[]'::jsonb)
    into v_providers
    from public.payment_provider_settings pps
   where pps.enabled is true;

  v_opts := v_opts || v_providers;

  return jsonb_build_object(
    'currency', v_cur,
    'available_minor', v_avail,
    'needed_minor', p_needed_minor,
    'shortfall_minor', v_shortfall,
    'wallet_enabled', v_wallet_on,
    'new_debits_enabled', v_debits_on,
    'fallback_attempted', false,
    'options', v_opts
  );
end $function$;

revoke all on function public.wallet_payment_recovery_options(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.wallet_payment_recovery_options(uuid, text, bigint) to service_role;

create or replace function public.my_wallet_payment_options(
  p_currency text default null,
  p_needed_minor bigint default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_org uuid;
begin
  v_org := public._pv2_assert_org_member(public.my_org_id());
  return public.wallet_payment_recovery_options(v_org, p_currency, p_needed_minor);
end $function$;

revoke all on function public.my_wallet_payment_options(text, bigint) from public, anon;
grant execute on function public.my_wallet_payment_options(text, bigint) to authenticated, service_role;

create table if not exists public.failed_charges (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  division_id uuid references public.divisions(id) on delete restrict,
  billable_event_id uuid references public.billable_events(id) on delete set null,
  event_key text not null,
  service_code text not null,
  currency char(3) not null check (currency in ('USD', 'CNY')),
  amount_minor bigint not null check (amount_minor > 0),
  mode text not null check (mode in ('explicit', 'autopay')),
  ref_type text,
  ref_id uuid,
  reason_code text not null,
  reason_detail text,
  status text not null default 'open' check (status in ('open', 'retrying', 'resolved', 'cancelled')),
  retry_count integer not null default 0 check (retry_count >= 0),
  last_retried_at timestamptz,
  last_retried_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_journal_id uuid references public.journals(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists failed_charges_open_uidx
  on public.failed_charges (org_id, event_key)
  where status in ('open', 'retrying');
create index if not exists failed_charges_org_idx
  on public.failed_charges (org_id, status, created_at desc);
create index if not exists failed_charges_status_idx
  on public.failed_charges (status, created_at desc);

alter table public.failed_charges enable row level security;
revoke all on table public.failed_charges from public, anon, authenticated;
grant all on table public.failed_charges to service_role;
grant select (
  id, org_id, division_id, billable_event_id, event_key, service_code, currency, amount_minor,
  mode, ref_type, ref_id, reason_code, reason_detail, status, retry_count,
  last_retried_at, resolved_at, resolved_journal_id, created_at, updated_at
) on table public.failed_charges to authenticated;

drop policy if exists failed_charges_read on public.failed_charges;
create policy failed_charges_read on public.failed_charges
  for select to authenticated
  using (
    org_id in (select public.my_org_ids())
    or (public.is_staff() and public.can('finance', 'view'))
  );

create or replace view public.failed_charge_queue with (security_invoker = true) as
  select fc.id,
         fc.org_id,
         fc.division_id,
         fc.billable_event_id,
         fc.event_key,
         fc.service_code,
         fc.currency,
         fc.amount_minor,
         fc.mode,
         fc.ref_type,
         fc.ref_id,
         fc.reason_code,
         fc.reason_detail,
         fc.status,
         fc.retry_count,
         fc.last_retried_at,
         fc.resolved_at,
         fc.resolved_journal_id,
         fc.created_at,
         fc.updated_at
    from public.failed_charges fc;

revoke all on public.failed_charge_queue from public, anon;
grant select on public.failed_charge_queue to authenticated, service_role;

create table if not exists public.wallet_duplicate_detections (
  id uuid primary key default gen_random_uuid(),
  duplicate_kind text not null check (duplicate_kind in (
    'duplicate_business_event',
    'duplicate_event_key_conflict',
    'duplicate_refund_attempt',
    'over_refund_detected',
    'duplicate_charge_same_ref'
  )),
  org_id uuid references public.organizations(id) on delete set null,
  service_code text,
  event_key text,
  existing_event_key text,
  ref_type text,
  ref_id text,
  currency char(3),
  expected_minor bigint,
  attempted_minor bigint,
  detail text not null,
  status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')),
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  resolved_note text,
  detected_at timestamptz not null default now()
);

create index if not exists wallet_dup_det_status_idx
  on public.wallet_duplicate_detections (status, detected_at desc);
create index if not exists wallet_dup_det_org_idx
  on public.wallet_duplicate_detections (org_id, detected_at desc);

alter table public.wallet_duplicate_detections enable row level security;
revoke all on table public.wallet_duplicate_detections from public, anon, authenticated;
grant all on table public.wallet_duplicate_detections to service_role;
grant select (
  id, duplicate_kind, org_id, service_code, event_key, existing_event_key,
  ref_type, ref_id, currency, expected_minor, attempted_minor, detail,
  status, resolved_at, resolved_note, detected_at
) on table public.wallet_duplicate_detections to authenticated;

drop policy if exists wallet_duplicate_detections_finance_read on public.wallet_duplicate_detections;
create policy wallet_duplicate_detections_finance_read on public.wallet_duplicate_detections
  for select to authenticated
  using (public.is_staff() and public.can('finance', 'view'));

create or replace function public._pv2_record_duplicate_detection(
  p_kind text,
  p_org uuid,
  p_service_code text,
  p_event_key text,
  p_existing_event_key text,
  p_ref_type text,
  p_ref_id text,
  p_currency text,
  p_expected_minor bigint,
  p_attempted_minor bigint,
  p_detail text
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
begin
  select id into v_id
    from public.wallet_duplicate_detections
   where status = 'open'
     and duplicate_kind = p_kind
     and org_id is not distinct from p_org
     and event_key is not distinct from p_event_key
     and existing_event_key is not distinct from p_existing_event_key
     and ref_type is not distinct from p_ref_type
     and ref_id is not distinct from p_ref_id
   limit 1;

  if v_id is not null then
    return v_id;
  end if;

  insert into public.wallet_duplicate_detections (
    duplicate_kind, org_id, service_code, event_key, existing_event_key,
    ref_type, ref_id, currency, expected_minor, attempted_minor, detail
  )
  values (
    p_kind, p_org, p_service_code, p_event_key, p_existing_event_key,
    p_ref_type, p_ref_id, upper(btrim(coalesce(p_currency, 'USD')))::bpchar,
    p_expected_minor, p_attempted_minor, left(coalesce(p_detail, p_kind), 1000)
  )
  returning id into v_id;

  return v_id;
end $function$;

revoke all on function public._pv2_record_duplicate_detection(text, uuid, text, text, text, text, text, text, bigint, bigint, text) from public, anon, authenticated;
grant execute on function public._pv2_record_duplicate_detection(text, uuid, text, text, text, text, text, text, bigint, bigint, text) to service_role;

-- Gateway debit wrapper: builds on PV2-A's pay_event without altering pay_event;
-- surfaces duplicate business events, records failed_charges on debit refusal, never falls back or overdrafts.
create or replace function public.wallet_charge_billable_event(
  p_event_key text,
  p_org uuid,
  p_currency text,
  p_service_code text,
  p_amount_minor bigint,
  p_mode text default 'explicit',
  p_ref_type text default null,
  p_ref_id uuid default null,
  p_memo text default null,
  p_kind text default 'usage',
  p_stream text default null,
  p_division_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_key text := nullif(btrim(coalesce(p_event_key, '')), '');
  v_cur text := upper(btrim(coalesce(p_currency, public.current_platform_currency())));
  v_svc text := nullif(btrim(coalesce(p_service_code, '')), '');
  v_mode text := lower(btrim(coalesce(p_mode, 'explicit')));
  v_dup public.billable_events;
  v_dup_id uuid;
  v_res jsonb;
  v_err text;
  v_code text;
  v_ev_id uuid;
  v_fc_id uuid;
  v_div uuid;
  v_opts jsonb;
begin
  if v_key is null then raise exception 'EVENT_KEY_REQUIRED' using errcode = 'P0001'; end if;
  if p_org is null then raise exception 'NO_ORG' using errcode = 'P0001'; end if;
  if v_svc is null then raise exception 'SERVICE_REQUIRED' using errcode = 'P0001'; end if;
  if v_cur not in ('USD', 'CNY') then raise exception 'UNSUPPORTED_CURRENCY: %', v_cur using errcode = 'P0001'; end if;
  if v_mode not in ('explicit', 'autopay') then raise exception 'INVALID_MODE: %', p_mode using errcode = 'P0001'; end if;

  -- Detect same business event charged under a different event_key
  if p_ref_type is not null and p_ref_id is not null then
    select * into v_dup
      from public.billable_events be
     where be.org_id = p_org
       and be.service_code = v_svc
       and be.ref_type = p_ref_type
       and be.ref_id = p_ref_id
       and be.event_key <> v_key
       and be.status in ('captured', 'refunded')
     limit 1;
    if v_dup.id is not null then
      v_dup_id := public._pv2_record_duplicate_detection(
        'duplicate_business_event', p_org, v_svc, v_key, v_dup.event_key,
        p_ref_type, p_ref_id::text, v_cur, v_dup.amount_minor, p_amount_minor,
        format('Duplicate charge blocked: (%s, %s:%s) already captured under event_key %s; attempted new key %s',
               v_svc, p_ref_type, p_ref_id, v_dup.event_key, v_key)
      );
      perform public.audit(
        'wallet.duplicate_event_blocked', p_org, v_svc, p_ref_type, p_ref_id::text, null,
        jsonb_build_object('duplicate_id', v_dup_id, 'attempted_key', v_key, 'existing_key', v_dup.event_key)
      );
      return jsonb_build_object(
        'ok', false,
        'code', 'DUPLICATE_BUSINESS_EVENT',
        'duplicate_detected', true,
        'duplicate_id', v_dup_id,
        'existing_event_id', v_dup.id,
        'existing_event_key', v_dup.event_key
      );
    end if;
  end if;

  begin
    v_res := public.pay_event(
      v_key, p_org, v_cur, v_svc, p_amount_minor, v_mode,
      p_ref_type, p_ref_id, p_memo, p_kind, p_stream, p_division_id
    );

    update public.failed_charges
       set status = 'resolved',
           resolved_at = now(),
           resolved_by = auth.uid(),
           resolved_journal_id = nullif(v_res ->> 'journal_id', '')::uuid,
           updated_at = now()
     where org_id = p_org
       and event_key = v_key
       and status in ('open', 'retrying');

    return v_res;
  exception when others then
    v_err := sqlerrm;
    v_code := upper(btrim(split_part(v_err, ':', 1)));
    if v_code = '' then v_code := 'PAYMENT_FAILED'; end if;

    if v_code = 'EVENT_KEY_CONFLICT' then
      v_dup_id := public._pv2_record_duplicate_detection(
        'duplicate_event_key_conflict', p_org, v_svc, v_key, v_key,
        p_ref_type, coalesce(p_ref_id::text, v_key), v_cur, null, p_amount_minor,
        left(v_err, 500)
      );
      return jsonb_build_object(
        'ok', false,
        'code', v_code,
        'duplicate_detected', true,
        'duplicate_id', v_dup_id,
        'message', v_err
      );
    end if;

    -- Record failure in failed_charges (and failed billable_event when positive & owned) without blind retry
    if p_amount_minor is not null and p_amount_minor > 0
       and exists (select 1 from public.organizations where id = p_org and archived_at is null) then
      v_div := coalesce(
        p_division_id,
        case when lower(v_svc) in ('ads', 'advertising') or p_ref_type = 'ad_campaign' then null
             else coalesce(public.division_id_of(public.division_code_for_service(v_svc)), public.division_id_of('SRC')) end
      );

      insert into public.billable_events (
        event_key, org_id, division_id, currency, service_code, stream, kind, mode,
        amount_minor, status, ref_type, ref_id, memo, error_code, created_by
      )
      values (
        v_key, p_org, v_div, v_cur::bpchar, v_svc,
        coalesce(nullif(btrim(coalesce(p_stream, '')), ''), lower(v_svc)),
        coalesce(nullif(btrim(coalesce(p_kind, '')), ''), 'usage'),
        v_mode, p_amount_minor, 'failed', p_ref_type, p_ref_id, p_memo, v_code, auth.uid()
      )
      on conflict (event_key) do update
        set status = case when public.billable_events.status in ('captured', 'refunded') then public.billable_events.status else 'failed' end,
            error_code = case when public.billable_events.status in ('captured', 'refunded') then public.billable_events.error_code else excluded.error_code end,
            updated_at = now()
      where public.billable_events.org_id = p_org
      returning id into v_ev_id;

      if v_ev_id is null then
        select id into v_ev_id from public.billable_events where event_key = v_key and org_id = p_org;
      end if;

      insert into public.failed_charges (
        org_id, division_id, billable_event_id, event_key, service_code, currency,
        amount_minor, mode, ref_type, ref_id, reason_code, reason_detail, status
      )
      values (
        p_org, v_div, v_ev_id, v_key, v_svc, v_cur::bpchar,
        p_amount_minor, v_mode, p_ref_type, p_ref_id, v_code, left(v_err, 500), 'open'
      )
      on conflict (org_id, event_key) where status in ('open', 'retrying') do update
        set reason_code = excluded.reason_code,
            reason_detail = excluded.reason_detail,
            amount_minor = excluded.amount_minor,
            mode = excluded.mode,
            updated_at = now()
      returning id into v_fc_id;

      perform public.audit(
        'wallet.charge_failed', p_org, v_svc, coalesce(p_ref_type, 'billable_event'),
        coalesce(p_ref_id::text, v_key), null,
        jsonb_build_object('event_key', v_key, 'failed_charge_id', v_fc_id, 'reason_code', v_code, 'amount_minor', p_amount_minor, 'currency', v_cur, 'mode', v_mode)
      );
    end if;

    v_opts := public.wallet_payment_recovery_options(p_org, v_cur, p_amount_minor);

    return jsonb_build_object(
      'ok', false,
      'code', v_code,
      'status', 'awaiting_payment',
      'event_key', v_key,
      'billable_event_id', v_ev_id,
      'failed_charge_id', v_fc_id,
      'currency', v_cur,
      'available_minor', (v_opts ->> 'available_minor')::bigint,
      'needed_minor', p_amount_minor,
      'shortfall_minor', (v_opts ->> 'shortfall_minor')::bigint,
      'fallback_attempted', false,
      'payment_options', v_opts -> 'options',
      'message', v_err
    );
  end;
end $function$;

revoke all on function public.wallet_charge_billable_event(text, uuid, text, text, bigint, text, text, uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.wallet_charge_billable_event(text, uuid, text, text, bigint, text, text, uuid, text, text, text, uuid) to service_role;

create or replace function public.refund_wallet_billable_event(
  p_event_key text,
  p_amount_minor bigint,
  p_refund_key text default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_ev public.billable_events;
  v_res jsonb;
  v_err text;
  v_code text;
  v_dup_id uuid;
begin
  begin
    v_res := public.refund_event(p_event_key, p_amount_minor, p_refund_key, p_reason);
    return v_res;
  exception when others then
    v_err := sqlerrm;
    v_code := upper(btrim(split_part(v_err, ':', 1)));
    if v_code in ('REFUND_KEY_CONFLICT', 'REFUND_EXCEEDS_CAPTURED') then
      select * into v_ev from public.billable_events where event_key = p_event_key;
      v_dup_id := public._pv2_record_duplicate_detection(
        case when v_code = 'REFUND_KEY_CONFLICT' then 'duplicate_refund_attempt' else 'over_refund_detected' end,
        v_ev.org_id,
        v_ev.service_code,
        coalesce(p_refund_key, p_event_key),
        p_event_key,
        v_ev.ref_type,
        coalesce(v_ev.ref_id::text, v_ev.id::text),
        coalesce(trim(v_ev.currency), 'USD'),
        v_ev.amount_minor,
        p_amount_minor,
        left(v_err, 500)
      );
      return jsonb_build_object(
        'ok', false,
        'code', v_code,
        'duplicate_detected', true,
        'duplicate_id', v_dup_id,
        'message', v_err
      );
    end if;
    raise;
  end;
end $function$;

revoke all on function public.refund_wallet_billable_event(text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.refund_wallet_billable_event(text, bigint, text, text) to service_role;

-- Explicit retry ONLY (never blind retry; customer owner/buyer or Finance approver with step-up).
create or replace function public.retry_failed_charge(
  p_failed_charge_id uuid,
  p_as_explicit boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_jwt_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role');
  v_is_customer boolean := false;
  v_is_finance boolean := false;
  fc public.failed_charges;
  v_mode text;
  v_res jsonb;
  v_err text;
  v_code text;
  v_opts jsonb;
begin
  select * into fc from public.failed_charges where id = p_failed_charge_id for update;
  if fc.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  if v_jwt_role <> 'service_role' or v_uid is not null then
    if v_uid is null then
      raise exception 'NOT_SIGNED_IN' using errcode = 'P0001';
    end if;
    select exists (
      select 1 from public.org_members m
       where m.org_id = fc.org_id and m.user_id = v_uid and m.member_role in ('owner', 'buyer', 'admin')
    ) into v_is_customer;
    v_is_finance := public.is_staff() and (public.can('finance', 'approve') or public.is_admin());
    if not (v_is_customer or v_is_finance) then
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;
    if v_is_finance and not v_is_customer then
      perform public.require_step_up();
    end if;
  end if;

  if fc.status <> 'open' then
    raise exception 'INVALID_TRANSITION: failed charge is %', fc.status using errcode = 'P0001';
  end if;

  if coalesce(p_as_explicit, false) and not v_is_customer then
    raise exception 'FORBIDDEN: only the customer organization can switch a failed autopay charge to explicit payment' using errcode = 'P0001';
  end if;

  v_mode := case when coalesce(p_as_explicit, false) then 'explicit' else fc.mode end;

  begin
    v_res := public.pay_event(
      fc.event_key, fc.org_id, trim(fc.currency), fc.service_code, fc.amount_minor,
      v_mode, fc.ref_type, fc.ref_id, 'Explicit retry · ' || fc.event_key, 'usage', null, fc.division_id
    );

    update public.failed_charges
       set status = 'resolved',
           retry_count = retry_count + 1,
           last_retried_at = now(),
           last_retried_by = v_uid,
           resolved_at = now(),
           resolved_by = v_uid,
           resolved_journal_id = nullif(v_res ->> 'journal_id', '')::uuid,
           updated_at = now()
     where id = fc.id;

    perform public.audit(
      'wallet.failed_charge_retried_ok', fc.org_id, fc.service_code, 'failed_charge', fc.id::text,
      jsonb_build_object('status', 'open', 'reason_code', fc.reason_code),
      jsonb_build_object('status', 'resolved', 'mode', v_mode, 'journal_id', v_res ->> 'journal_id')
    );

    return v_res || jsonb_build_object('failed_charge_id', fc.id, 'retried', true);
  exception when others then
    v_err := sqlerrm;
    v_code := upper(btrim(split_part(v_err, ':', 1)));
    if v_code = '' then v_code := 'PAYMENT_FAILED'; end if;

    update public.failed_charges
       set reason_code = v_code,
           reason_detail = left(v_err, 500),
           retry_count = retry_count + 1,
           last_retried_at = now(),
           last_retried_by = v_uid,
           updated_at = now()
     where id = fc.id;

    perform public.audit(
      'wallet.failed_charge_retry_failed', fc.org_id, fc.service_code, 'failed_charge', fc.id::text,
      jsonb_build_object('status', 'open', 'reason_code', fc.reason_code),
      jsonb_build_object('status', 'open', 'reason_code', v_code, 'mode', v_mode)
    );

    v_opts := public.wallet_payment_recovery_options(fc.org_id, trim(fc.currency), fc.amount_minor);

    return jsonb_build_object(
      'ok', false,
      'code', v_code,
      'status', 'awaiting_payment',
      'failed_charge_id', fc.id,
      'retried', true,
      'currency', trim(fc.currency),
      'available_minor', (v_opts ->> 'available_minor')::bigint,
      'needed_minor', fc.amount_minor,
      'shortfall_minor', (v_opts ->> 'shortfall_minor')::bigint,
      'fallback_attempted', false,
      'payment_options', v_opts -> 'options',
      'message', v_err
    );
  end;
end $function$;

revoke all on function public.retry_failed_charge(uuid, boolean) from public, anon;
grant execute on function public.retry_failed_charge(uuid, boolean) to authenticated, service_role;

create or replace function public.list_my_failed_charges(
  p_status text default 'open'
)
returns table (
  id uuid,
  event_key text,
  service_code text,
  currency char(3),
  amount_minor bigint,
  mode text,
  ref_type text,
  ref_id uuid,
  reason_code text,
  reason_detail text,
  status text,
  retry_count integer,
  last_retried_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_org uuid;
  v_st text := nullif(lower(btrim(coalesce(p_status, 'open'))), '');
begin
  v_org := public._pv2_assert_org_member(public.my_org_id());
  return query
  select fc.id, fc.event_key, fc.service_code, fc.currency, fc.amount_minor, fc.mode,
         fc.ref_type, fc.ref_id, fc.reason_code, fc.reason_detail, fc.status,
         fc.retry_count, fc.last_retried_at, fc.resolved_at, fc.created_at
    from public.failed_charges fc
   where fc.org_id = v_org
     and (v_st is null or v_st = 'all' or fc.status = v_st)
   order by fc.created_at desc;
end $function$;

revoke all on function public.list_my_failed_charges(text) from public, anon;
grant execute on function public.list_my_failed_charges(text) to authenticated, service_role;

create or replace function public.finance_failed_charges_queue(
  p_status text default 'open',
  p_limit integer default 100
)
returns table (
  id uuid,
  org_id uuid,
  org_name text,
  event_key text,
  service_code text,
  currency char(3),
  amount_minor bigint,
  mode text,
  ref_type text,
  ref_id uuid,
  reason_code text,
  reason_detail text,
  status text,
  retry_count integer,
  last_retried_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_st text := nullif(lower(btrim(coalesce(p_status, 'open'))), '');
begin
  if auth.uid() is not null and not (public.is_staff() and public.can('finance', 'view')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return query
  select fc.id, fc.org_id, o.name, fc.event_key, fc.service_code, fc.currency, fc.amount_minor,
         fc.mode, fc.ref_type, fc.ref_id, fc.reason_code, fc.reason_detail, fc.status,
         fc.retry_count, fc.last_retried_at, fc.resolved_at, fc.created_at
    from public.failed_charges fc
    join public.organizations o on o.id = fc.org_id
   where v_st is null or v_st = 'all' or fc.status = v_st
   order by fc.created_at desc
   limit greatest(1, least(coalesce(p_limit, 100), 500));
end $function$;

revoke all on function public.finance_failed_charges_queue(text, integer) from public, anon;
grant execute on function public.finance_failed_charges_queue(text, integer) to authenticated, service_role;

create or replace function public.finance_duplicate_detections(
  p_status text default 'open',
  p_limit integer default 100
)
returns table (
  id uuid,
  duplicate_kind text,
  org_id uuid,
  service_code text,
  event_key text,
  existing_event_key text,
  ref_type text,
  ref_id text,
  currency char(3),
  expected_minor bigint,
  attempted_minor bigint,
  detail text,
  status text,
  detected_at timestamptz
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_st text := nullif(lower(btrim(coalesce(p_status, 'open'))), '');
begin
  if auth.uid() is not null and not (public.is_staff() and public.can('finance', 'view')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return query
  select d.id, d.duplicate_kind, d.org_id, d.service_code, d.event_key, d.existing_event_key,
         d.ref_type, d.ref_id, d.currency, d.expected_minor, d.attempted_minor, d.detail,
         d.status, d.detected_at
    from public.wallet_duplicate_detections d
   where v_st is null or v_st = 'all' or d.status = v_st
   order by d.detected_at desc
   limit greatest(1, least(coalesce(p_limit, 100), 500));
end $function$;

revoke all on function public.finance_duplicate_detections(text, integer) from public, anon;
grant execute on function public.finance_duplicate_detections(text, integer) to authenticated, service_role;

-- Read-only scan that surfaces any duplicate business events or over-refunds already in DB tables.
create or replace function public.detect_wallet_duplicates()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r record;
  v_count integer := 0;
begin
  if auth.uid() is not null and not (public.is_staff() and public.can('finance', 'view')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- 1. Same business event (org_id, service_code, ref_type, ref_id) captured more than once in billable_events
  for r in
    select be.org_id, be.service_code, be.ref_type, be.ref_id::text as ref_id,
           upper(trim(be.currency)) as currency,
           min(be.event_key) as first_key,
           max(be.event_key) as latest_key,
           sum(coalesce(be.amount_minor, 0))::bigint as total_amt,
           min(coalesce(be.amount_minor, 0))::bigint as unit_amt,
           count(*) as cnt
      from public.billable_events be
     where be.ref_type is not null
       and be.ref_id is not null
       and be.status in ('captured', 'refunded')
     group by be.org_id, be.service_code, be.ref_type, be.ref_id, upper(trim(be.currency))
    having count(*) > 1
  loop
    perform public._pv2_record_duplicate_detection(
      'duplicate_business_event', r.org_id, r.service_code, r.latest_key, r.first_key,
      r.ref_type, r.ref_id, r.currency, r.unit_amt, r.total_amt,
      format('Detected %s captured billable_events for (%s, %s:%s)', r.cnt, r.service_code, r.ref_type, r.ref_id)
    );
    v_count := v_count + 1;
  end loop;

  -- 2. Duplicate / over-refunds on billable_events
  for r in
    select be.id, be.org_id, be.service_code, be.event_key, be.ref_type, be.ref_id::text as ref_id,
           upper(trim(be.currency)) as currency,
           coalesce(be.amount_minor, 0)::bigint as captured_amt,
           greatest(
             be.refunded_minor,
             coalesce((select sum(ber.amount_minor) from public.billable_event_refunds ber where ber.billable_event_id = be.id and ber.status = 'completed'), 0)
           )::bigint as ref_amt
      from public.billable_events be
     where be.amount_minor is not null
       and (
         be.refunded_minor > be.amount_minor
         or coalesce((select sum(ber.amount_minor) from public.billable_event_refunds ber where ber.billable_event_id = be.id and ber.status = 'completed'), 0) > be.amount_minor
       )
  loop
    perform public._pv2_record_duplicate_detection(
      'over_refund_detected', r.org_id, r.service_code, r.event_key, r.event_key,
      r.ref_type, coalesce(r.ref_id, r.id::text), r.currency, r.captured_amt, r.ref_amt,
      format('Refunded %s exceeds captured %s on billable_event %s', r.ref_amt, r.captured_amt, r.event_key)
    );
    v_count := v_count + 1;
  end loop;

  -- 3. Duplicate / over-refunds on wallet_holds
  for r in
    select wh.id, wh.org_id, wh.service, wh.ref_type, wh.ref_id, upper(trim(wh.currency)) as currency,
           wh.captured_cents, wh.refunded_cents
      from public.wallet_holds wh
     where wh.refunded_cents > wh.captured_cents
  loop
    perform public._pv2_record_duplicate_detection(
      'over_refund_detected', r.org_id, r.service, 'wallet_hold:' || r.id::text, 'wallet_hold:' || r.id::text,
      r.ref_type, r.ref_id, r.currency, r.captured_cents, r.refunded_cents,
      format('Wallet hold %s refunded %s exceeds captured %s', r.id, r.refunded_cents, r.captured_cents)
    );
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('ok', true, 'duplicates_surfaced', v_count);
end $function$;

revoke all on function public.detect_wallet_duplicates() from public, anon;
grant execute on function public.detect_wallet_duplicates() to authenticated, service_role;

-- ── 4. Low-Balance Alerts (Threshold NULLABLE = off, simulation notification rows only, once per crossing) ─────
create table if not exists public.wallet_alert_settings (
  org_id uuid not null references public.organizations(id) on delete cascade,
  currency char(3) not null check (currency in ('USD', 'CNY')),
  low_balance_threshold_minor bigint check (low_balance_threshold_minor is null or low_balance_threshold_minor >= 0),
  is_below_threshold boolean not null default false,
  crossing_seq integer not null default 0,
  last_alerted_at timestamptz,
  last_alerted_balance_minor bigint,
  last_recovered_at timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (org_id, currency)
);

alter table public.wallet_alert_settings enable row level security;
revoke all on table public.wallet_alert_settings from public, anon, authenticated;
grant all on table public.wallet_alert_settings to service_role;
grant select (
  org_id, currency, low_balance_threshold_minor, is_below_threshold,
  last_alerted_at, last_alerted_balance_minor, last_recovered_at, updated_at
) on table public.wallet_alert_settings to authenticated;

drop policy if exists wallet_alert_settings_read on public.wallet_alert_settings;
create policy wallet_alert_settings_read on public.wallet_alert_settings
  for select to authenticated
  using (
    org_id in (select public.my_org_ids())
    or (public.is_staff() and (public.can('wallet', 'view') or public.can('finance', 'view')))
  );

create or replace function public.set_wallet_low_balance_threshold(
  p_currency text,
  p_threshold_minor bigint default null,
  p_org_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_role text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role');
  v_cur text := upper(btrim(coalesce(p_currency, public.current_platform_currency())));
  v_org uuid;
  v_old public.wallet_alert_settings;
  v_new public.wallet_alert_settings;
begin
  if v_cur not in ('USD', 'CNY') then
    raise exception 'UNSUPPORTED_CURRENCY: %', v_cur using errcode = 'P0001';
  end if;
  if p_threshold_minor is not null and p_threshold_minor < 0 then
    raise exception 'INVALID_AMOUNT: threshold cannot be negative' using errcode = 'P0001';
  end if;

  if v_role = 'service_role' and auth.uid() is null then
    v_org := p_org_id;
    if v_org is null then raise exception 'NO_ORG' using errcode = 'P0001'; end if;
  elsif public.is_staff() then
    if not (public.can('wallet', 'edit') or public.is_admin()) then
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;
    perform public.require_step_up();
    v_org := p_org_id;
    if v_org is null then raise exception 'NO_ORG' using errcode = 'P0001'; end if;
  else
    v_org := public._pv2_assert_org_owner_or_admin(coalesce(p_org_id, public.my_org_id()));
  end if;

  if not exists (select 1 from public.organizations where id = v_org and archived_at is null) then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  select * into v_old from public.wallet_alert_settings where org_id = v_org and currency = v_cur::bpchar for update;

  insert into public.wallet_alert_settings (
    org_id, currency, low_balance_threshold_minor, is_below_threshold, updated_by, updated_at
  )
  values (
    v_org, v_cur::bpchar, p_threshold_minor, false, auth.uid(), now()
  )
  on conflict (org_id, currency) do update set
    low_balance_threshold_minor = excluded.low_balance_threshold_minor,
    is_below_threshold = case when excluded.low_balance_threshold_minor is null then false else public.wallet_alert_settings.is_below_threshold end,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at
  returning * into v_new;

  perform public.audit(
    'wallet.low_balance_threshold_set', v_org, 'wallet', 'wallet_alert_settings', v_org::text || ':' || v_cur,
    case when v_old.org_id is null then null else jsonb_build_object('low_balance_threshold_minor', v_old.low_balance_threshold_minor) end,
    jsonb_build_object('low_balance_threshold_minor', v_new.low_balance_threshold_minor, 'currency', v_cur)
  );

  return jsonb_build_object(
    'ok', true,
    'org_id', v_new.org_id,
    'currency', trim(v_new.currency),
    'low_balance_threshold_minor', v_new.low_balance_threshold_minor,
    'enabled', v_new.low_balance_threshold_minor is not null
  );
end $function$;

revoke all on function public.set_wallet_low_balance_threshold(text, bigint, uuid) from public, anon;
grant execute on function public.set_wallet_low_balance_threshold(text, bigint, uuid) to authenticated, service_role;

create or replace function public.get_my_wallet_alert_settings(p_org_id uuid default null)
returns table (
  org_id uuid,
  currency char(3),
  low_balance_threshold_minor bigint,
  is_below_threshold boolean,
  last_alerted_at timestamptz,
  last_alerted_balance_minor bigint,
  last_recovered_at timestamptz
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_org uuid;
begin
  v_org := public._pv2_assert_org_member(coalesce(p_org_id, public.my_org_id()));
  return query
  select s.org_id, s.currency, s.low_balance_threshold_minor, s.is_below_threshold,
         s.last_alerted_at, s.last_alerted_balance_minor, s.last_recovered_at
    from public.wallet_alert_settings s
   where s.org_id = v_org
   order by s.currency;
end $function$;

revoke all on function public.get_my_wallet_alert_settings(uuid) from public, anon;
grant execute on function public.get_my_wallet_alert_settings(uuid) to authenticated, service_role;

create or replace function public.wallet_low_balance_alert_trg()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_cur text;
  v_acct_code text;
  s public.wallet_alert_settings;
  v_avail bigint;
  v_next_seq integer;
begin
  if new.org_id is null then
    return new;
  end if;

  select la.code, upper(trim(la.currency))
    into v_acct_code, v_cur
    from public.ledger_accounts la
   where la.id = new.account_id;

  if v_acct_code is null or v_acct_code not like 'wallet:%' then
    return new;
  end if;

  select * into s
    from public.wallet_alert_settings was
   where was.org_id = new.org_id
     and upper(trim(was.currency)) = v_cur
     and was.low_balance_threshold_minor is not null
   for update;

  if s.org_id is null then
    return new;
  end if;

  v_avail := public.wallet_available(new.org_id, v_cur);

  if new.debit_cents > 0 and v_avail < s.low_balance_threshold_minor and not s.is_below_threshold then
    v_next_seq := s.crossing_seq + 1;
    update public.wallet_alert_settings
       set is_below_threshold = true,
           crossing_seq = v_next_seq,
           last_alerted_at = now(),
           last_alerted_balance_minor = v_avail,
           updated_at = now()
     where org_id = s.org_id and currency = s.currency;

    -- Simulated notification row only (no external sending)
    insert into public.notifications (org_id, service, title, body, link, dedupe_key)
    values (
      s.org_id,
      'wallet',
      format('Low wallet balance (%s)', v_cur),
      format('Your %s wallet available balance (%s minor) fell below your configured alert threshold (%s minor). Top up to avoid payment interruptions.',
             v_cur, v_avail, s.low_balance_threshold_minor),
      '/account/wallet#add-funds',
      format('low-bal:%s:%s:%s', s.org_id::text, v_cur, v_next_seq)
    )
    on conflict (dedupe_key) do nothing;
  elsif new.credit_cents > 0 and v_avail >= s.low_balance_threshold_minor and s.is_below_threshold then
    update public.wallet_alert_settings
       set is_below_threshold = false,
           last_recovered_at = now(),
           updated_at = now()
     where org_id = s.org_id and currency = s.currency;
  end if;

  return new;
end $function$;

revoke all on function public.wallet_low_balance_alert_trg() from public, anon, authenticated;
grant execute on function public.wallet_low_balance_alert_trg() to service_role;

drop trigger if exists trg_wallet_low_balance_alert on public.ledger_entries;
create trigger trg_wallet_low_balance_alert
  after insert on public.ledger_entries
  for each row execute function public.wallet_low_balance_alert_trg();

-- ── 5. Transaction Statements (Customer Wallet History & Summary) ──────────────────────────────────────────────
-- Works even during emergency stop; strictly org-scoped via my_org_id(); never leaks internal margins or other tenants.
create or replace function public.my_wallet_statement(
  p_currency text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_type text default null,
  p_limit integer default 100,
  p_offset integer default 0
)
returns table (
  entry_id bigint,
  journal_id uuid,
  journal_number text,
  occurred_at timestamptz,
  currency text,
  entry_type text,
  debit_minor bigint,
  credit_minor bigint,
  running_balance_minor bigint,
  linked_document_number text,
  linked_document_type text,
  reference text,
  status text,
  reason text
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_org uuid;
  v_cur text := nullif(upper(btrim(coalesce(p_currency, ''))), '');
  v_type text := nullif(lower(btrim(coalesce(p_type, ''))), '');
begin
  v_org := public._pv2_assert_org_member(public.my_org_id());

  if v_cur is not null and v_cur not in ('USD', 'CNY') then
    raise exception 'UNSUPPORTED_CURRENCY: %', v_cur using errcode = 'P0001';
  end if;

  return query
  with raw_entries as (
    select le.id as entry_id,
           j.id as journal_id,
           j.number as journal_number,
           le.created_at as occurred_at,
           upper(trim(la.currency)) as currency,
           le.debit_cents as debit_minor,
           le.credit_cents as credit_minor,
           sum(le.credit_cents - le.debit_cents) over (
             partition by upper(trim(la.currency))
             order by le.created_at asc, le.id asc
           )::bigint as running_balance_minor,
           j.stream,
           j.ref_type,
           j.ref_id,
           j.idempotency_key,
           coalesce(nullif(btrim(le.memo), ''), j.memo) as memo
      from public.ledger_entries le
      join public.ledger_accounts la on la.id = le.account_id
      join public.journals j on j.id = le.journal_id
     where la.org_id = v_org
       and le.org_id = v_org
       and la.code like 'wallet:%'
       and (v_cur is null or upper(trim(la.currency)) = v_cur)
  ),
  enriched as (
    select r.entry_id,
           r.journal_id,
           r.journal_number,
           r.occurred_at,
           r.currency,
           case
             when r.stream = 'topup' or r.ref_type = 'wallet_topup' or coalesce(r.idempotency_key, '') like 'topup%' then 'topup'
             when r.stream = 'refunds' or r.ref_type in ('refund', 'credit_note') or coalesce(r.idempotency_key, '') ~ '^(refund|ev-refund|svc-refund|ds-refund|ds10-reweigh-refund|escrow-ref|escrow-refund):' then 'refund'
             when r.stream = 'adjustment' or r.ref_type = 'adjustment' or coalesce(r.idempotency_key, '') like 'wal-adj:%' then 'adjustment'
             when r.stream = 'withdrawal' or r.ref_type = 'wallet_withdrawal' then 'withdrawal'
             when coalesce(r.idempotency_key, '') like 'fxswitch:%' then 'fx'
             when coalesce(r.idempotency_key, '') ~ '^(hold|escrow-hold):' then 'hold'
             when coalesce(r.idempotency_key, '') ~ '^(release|escrow-rel|escrow-release|pool-release):' then 'release'
             else 'charge'
           end as entry_type,
           r.debit_minor,
           r.credit_minor,
           r.running_balance_minor,
           coalesce(
             doc_direct.number,
             doc_be.number,
             doc_ber.number,
             doc_wt.number,
             doc_esc.number,
             doc_so.number,
             doc_dpc.number
           ) as linked_document_number,
           coalesce(
             doc_direct.doc_type,
             doc_be.doc_type,
             doc_ber.doc_type,
             doc_wt.doc_type,
             doc_esc.doc_type,
             doc_so.doc_type,
             doc_dpc.doc_type
           ) as linked_document_type,
           coalesce(
             be.event_key,
             ber.refund_key,
             wt.reference,
             wh.ref_id,
             ord.code,
             so.order_number,
             doc_direct.number,
             wa.code,
             case when r.ref_type is not null and r.ref_id is not null then r.ref_type || ':' || r.ref_id::text end,
             r.journal_number
           ) as reference,
           coalesce(
             be.status,
             ber.status,
             wt.status::text,
             wh.status,
             eh.status,
             doc_direct.status,
             wa.status,
             'posted'
           ) as status,
           r.memo as reason
      from raw_entries r
      left join public.billable_events be
        on be.org_id = v_org and (be.journal_id = r.journal_id or (r.idempotency_key like 'ev:%' and be.event_key = substr(r.idempotency_key, 4)))
      left join public.documents doc_be
        on doc_be.id = be.document_id and doc_be.org_id = v_org
      left join public.billable_event_refunds ber
        on ber.org_id = v_org and ber.journal_id = r.journal_id
      left join public.billable_events be_ref
        on be_ref.id = ber.billable_event_id and be_ref.org_id = v_org
      left join public.documents doc_ber
        on doc_ber.id = be_ref.document_id and doc_ber.org_id = v_org
      left join public.documents doc_direct
        on r.ref_type = 'document' and doc_direct.id = r.ref_id and doc_direct.org_id = v_org
      left join public.wallet_topups wt
        on r.ref_type = 'wallet_topup' and wt.id = r.ref_id and wt.org_id = v_org
      left join public.documents doc_wt
        on doc_wt.id = wt.receipt_id and doc_wt.org_id = v_org
      left join public.wallet_holds wh
        on r.ref_type = 'wallet_hold' and wh.id = r.ref_id and wh.org_id = v_org and coalesce(r.idempotency_key, '') not like 'escrow-%'
      left join public.escrow_holds eh
        on eh.id = r.ref_id and eh.org_id = v_org and coalesce(r.idempotency_key, '') like 'escrow-%'
      left join public.documents doc_esc
        on doc_esc.id = eh.invoice_id and doc_esc.org_id = v_org
      left join public.wallet_adjustments wa
        on r.ref_type = 'adjustment' and wa.id = r.ref_id and wa.org_id = v_org
      left join public.orders ord
        on r.ref_type = 'order' and ord.id = r.ref_id and ord.org_id = v_org
      left join public.store_orders so
        on r.ref_type = 'store_order' and so.id = r.ref_id and so.org_id = v_org
      left join lateral (
        select d.number, d.doc_type
          from public.documents d
         where d.org_id = v_org
           and r.ref_type = 'store_order'
           and r.ref_id is not null
           and d.data ->> 'store_order_id' = r.ref_id::text
           and d.doc_type in ('commercial_invoice', 'credit_note')
         order by d.created_at desc
         limit 1
      ) doc_so on true
      left join public.dropship_plan_charges dpc
        on r.ref_type = 'dropship_plan_charge' and dpc.id = r.ref_id and dpc.org_id = v_org
      left join public.documents doc_dpc
        on doc_dpc.id = dpc.invoice_id and doc_dpc.org_id = v_org
  )
  select e.entry_id,
         e.journal_id,
         e.journal_number,
         e.occurred_at,
         e.currency,
         e.entry_type,
         e.debit_minor,
         e.credit_minor,
         e.running_balance_minor,
         e.linked_document_number,
         e.linked_document_type,
         e.reference,
         e.status,
         e.reason
    from enriched e
   where (p_from is null or e.occurred_at >= p_from)
     and (p_to is null or e.occurred_at <= p_to)
     and (v_type is null or v_type = 'all' or e.entry_type = v_type)
   order by e.occurred_at asc, e.entry_id asc
   limit greatest(1, least(coalesce(p_limit, 100), 1000))
   offset greatest(0, coalesce(p_offset, 0));
end $function$;

revoke all on function public.my_wallet_statement(text, timestamptz, timestamptz, text, integer, integer) from public, anon;
grant execute on function public.my_wallet_statement(text, timestamptz, timestamptz, text, integer, integer) to authenticated, service_role;

create or replace function public.my_wallet_statement_summary(
  p_currency text default null,
  p_from timestamptz default null,
  p_to timestamptz default null
)
returns table (
  currency text,
  opening_balance_minor bigint,
  debits_minor bigint,
  credits_minor bigint,
  closing_balance_minor bigint,
  entry_count bigint
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_org uuid;
  v_cur text := nullif(upper(btrim(coalesce(p_currency, ''))), '');
begin
  v_org := public._pv2_assert_org_member(public.my_org_id());
  if v_cur is not null and v_cur not in ('USD', 'CNY') then
    raise exception 'UNSUPPORTED_CURRENCY: %', v_cur using errcode = 'P0001';
  end if;

  return query
  with acct_entries as (
    select upper(trim(la.currency)) as currency,
           le.created_at,
           le.debit_cents,
           le.credit_cents
      from public.ledger_entries le
      join public.ledger_accounts la on la.id = le.account_id
     where la.org_id = v_org
       and le.org_id = v_org
       and la.code like 'wallet:%'
       and (v_cur is null or upper(trim(la.currency)) = v_cur)
  ),
  agg as (
    select ae.currency,
           coalesce(sum(case when p_from is not null and ae.created_at < p_from then ae.credit_cents - ae.debit_cents else 0 end), 0)::bigint as opening_balance_minor,
           coalesce(sum(case when (p_from is null or ae.created_at >= p_from) and (p_to is null or ae.created_at <= p_to) then ae.debit_cents else 0 end), 0)::bigint as debits_minor,
           coalesce(sum(case when (p_from is null or ae.created_at >= p_from) and (p_to is null or ae.created_at <= p_to) then ae.credit_cents else 0 end), 0)::bigint as credits_minor,
           count(*) filter (where (p_from is null or ae.created_at >= p_from) and (p_to is null or ae.created_at <= p_to))::bigint as entry_count
      from acct_entries ae
     group by ae.currency
  )
  select a.currency,
         a.opening_balance_minor,
         a.debits_minor,
         a.credits_minor,
         (a.opening_balance_minor - a.debits_minor + a.credits_minor)::bigint as closing_balance_minor,
         a.entry_count
    from agg a
   order by a.currency;
end $function$;

revoke all on function public.my_wallet_statement_summary(text, timestamptz, timestamptz) from public, anon;
grant execute on function public.my_wallet_statement_summary(text, timestamptz, timestamptz) to authenticated, service_role;

-- ── 6. Daily Reconciliation (Read-only checks, never auto-correcting, scheduled via pg_cron) ──────────────────
create table if not exists public.wallet_reconciliation_runs (
  id uuid primary key default gen_random_uuid(),
  run_at timestamptz not null default now(),
  triggered_by uuid references auth.users(id) on delete set null,
  trigger_source text not null default 'cron' check (trigger_source in ('cron', 'manual')),
  status text not null check (status in ('clean', 'discrepancies_found')),
  discrepancy_count integer not null default 0 check (discrepancy_count >= 0),
  checks_summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists wallet_recon_runs_at_idx on public.wallet_reconciliation_runs (run_at desc);

alter table public.wallet_reconciliation_runs enable row level security;
revoke all on table public.wallet_reconciliation_runs from public, anon, authenticated;
grant all on table public.wallet_reconciliation_runs to service_role;
grant select (id, run_at, trigger_source, status, discrepancy_count, checks_summary, created_at) on table public.wallet_reconciliation_runs to authenticated;

drop policy if exists wallet_recon_runs_staff_read on public.wallet_reconciliation_runs;
create policy wallet_recon_runs_staff_read on public.wallet_reconciliation_runs
  for select to authenticated
  using (public.is_staff() and public.can('finance', 'view'));

create table if not exists public.wallet_reconciliation_findings (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.wallet_reconciliation_runs(id) on delete cascade,
  check_kind text not null check (check_kind in (
    'ledger_unbalanced',
    'negative_wallet',
    'hold_subledger_mismatch',
    'escrow_subledger_mismatch',
    'billable_event_journal_mismatch',
    'settlement_missing_in_ledger',
    'settlement_amount_mismatch',
    'settlement_currency_mismatch',
    'duplicate_business_event',
    'duplicate_refund'
  )),
  severity text not null default 'high' check (severity in ('low', 'medium', 'high', 'critical')),
  org_id uuid references public.organizations(id) on delete set null,
  currency char(3),
  ref_type text,
  ref_id text,
  expected_minor bigint,
  actual_minor bigint,
  detail text not null,
  status text not null default 'open' check (status in ('open', 'resolved')),
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_note text,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists wallet_recon_findings_run_idx on public.wallet_reconciliation_findings (run_id);
create index if not exists wallet_recon_findings_open_idx on public.wallet_reconciliation_findings (status, check_kind, created_at desc);

alter table public.wallet_reconciliation_findings enable row level security;
revoke all on table public.wallet_reconciliation_findings from public, anon, authenticated;
grant all on table public.wallet_reconciliation_findings to service_role;
grant select (
  id, run_id, check_kind, severity, org_id, currency, ref_type, ref_id,
  expected_minor, actual_minor, detail, status, resolved_at, resolved_note, created_at
) on table public.wallet_reconciliation_findings to authenticated;

drop policy if exists wallet_recon_findings_staff_read on public.wallet_reconciliation_findings;
create policy wallet_recon_findings_staff_read on public.wallet_reconciliation_findings
  for select to authenticated
  using (public.is_staff() and public.can('finance', 'view'));

-- Strictly read-only across financial tables (inserts only reconciliation run/finding rows and staff_notify alerts).
create or replace function public.run_daily_wallet_reconciliation(
  p_trigger_source text default 'manual'
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_src text := case when lower(coalesce(p_trigger_source, 'manual')) = 'cron' then 'cron' else 'manual' end;
  v_run_id uuid;
  v_unbal_cnt int := 0;
  v_neg_wal_cnt int := 0;
  v_hold_mis_cnt int := 0;
  v_escrow_mis_cnt int := 0;
  v_ev_mis_cnt int := 0;
  v_settle_cnt int := 0;
  v_settle_mis_cnt int := 0;
  v_dup_cnt int := 0;
  v_total int := 0;
  v_summary jsonb;
  r record;
begin
  if auth.uid() is not null and not (public.is_staff() and public.can('finance', 'view')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if not pg_try_advisory_xact_lock(hashtext('cron:run_daily_wallet_reconciliation')) then
    return jsonb_build_object('skipped', true, 'reason', 'lock_held');
  end if;

  insert into public.wallet_reconciliation_runs (triggered_by, trigger_source, status, discrepancy_count)
  values (auth.uid(), v_src, 'clean', 0)
  returning id into v_run_id;

  -- 1a. Accounting ledger check: unbalanced journals per currency
  for r in
    select le.journal_id, upper(trim(le.currency)) as currency,
           sum(le.debit_cents)::bigint as debits,
           sum(le.credit_cents)::bigint as credits
      from public.ledger_entries le
     group by le.journal_id, upper(trim(le.currency))
    having sum(le.debit_cents) <> sum(le.credit_cents)
  loop
    insert into public.wallet_reconciliation_findings (
      run_id, check_kind, severity, currency, ref_type, ref_id, expected_minor, actual_minor, detail
    )
    values (
      v_run_id, 'ledger_unbalanced', 'critical', r.currency::bpchar, 'journal', r.journal_id::text,
      r.debits, r.credits,
      format('Journal %s (%s) unbalanced: debits=%s credits=%s', r.journal_id, r.currency, r.debits, r.credits)
    );
    v_unbal_cnt := v_unbal_cnt + 1;
  end loop;

  -- 1b. Wallet balances must never be negative
  for r in
    select la.org_id, upper(trim(la.currency)) as currency,
           coalesce(sum(le.credit_cents - le.debit_cents), 0)::bigint as bal
      from public.ledger_accounts la
      left join public.ledger_entries le on le.account_id = la.id
     where la.code like 'wallet:%'
     group by la.id, la.org_id, upper(trim(la.currency))
    having coalesce(sum(le.credit_cents - le.debit_cents), 0) < 0
  loop
    insert into public.wallet_reconciliation_findings (
      run_id, check_kind, severity, org_id, currency, ref_type, ref_id, expected_minor, actual_minor, detail
    )
    values (
      v_run_id, 'negative_wallet', 'high', r.org_id, r.currency::bpchar, 'organization', r.org_id::text,
      0, r.bal,
      format('Wallet %s (%s) has negative ledger balance %s', r.org_id, r.currency, r.bal)
    );
    v_neg_wal_cnt := v_neg_wal_cnt + 1;
  end loop;

  -- 2a. Hold subledger check: hold:<org>:<cur> vs open wallet_holds
  for r in
    with l as (
      select la.org_id, upper(trim(la.currency)) as currency,
             coalesce(sum(le.credit_cents - le.debit_cents), 0)::bigint as ledger_bal
        from public.ledger_accounts la
        left join public.ledger_entries le on le.account_id = la.id
       where la.code like 'hold:%'
       group by la.org_id, upper(trim(la.currency))
    ),
    t as (
      select wh.org_id, upper(trim(wh.currency)) as currency,
             coalesce(sum(wh.amount_cents), 0)::bigint as table_bal
        from public.wallet_holds wh
       where wh.status = 'open'
       group by wh.org_id, upper(trim(wh.currency))
    )
    select coalesce(l.org_id, t.org_id) as org_id,
           coalesce(l.currency, t.currency) as currency,
           coalesce(t.table_bal, 0)::bigint as expected_minor,
           coalesce(l.ledger_bal, 0)::bigint as actual_minor
      from l full outer join t on t.org_id = l.org_id and t.currency = l.currency
     where coalesce(t.table_bal, 0) <> coalesce(l.ledger_bal, 0)
  loop
    insert into public.wallet_reconciliation_findings (
      run_id, check_kind, severity, org_id, currency, ref_type, ref_id, expected_minor, actual_minor, detail
    )
    values (
      v_run_id, 'hold_subledger_mismatch', 'high', r.org_id, r.currency::bpchar, 'wallet_holds', r.org_id::text,
      r.expected_minor, r.actual_minor,
      format('hold:%s (%s) subledger mismatch: wallet_holds open=%s vs hold: ledger=%s',
             r.org_id, r.currency, r.expected_minor, r.actual_minor)
    );
    v_hold_mis_cnt := v_hold_mis_cnt + 1;
  end loop;

  -- 2b. Escrow protection subledger check: hold_prot:<org>:<cur> vs active escrow_holds
  for r in
    with l as (
      select la.org_id, upper(trim(la.currency)) as currency,
             coalesce(sum(le.credit_cents - le.debit_cents), 0)::bigint as ledger_bal
        from public.ledger_accounts la
        left join public.ledger_entries le on le.account_id = la.id
       where la.code like 'hold_prot:%'
       group by la.org_id, upper(trim(la.currency))
    ),
    t as (
      select eh.org_id, upper(trim(eh.currency)) as currency,
             coalesce(sum(eh.amount_cents - eh.released_cents - eh.refunded_cents), 0)::bigint as table_bal
        from public.escrow_holds eh
       where eh.status in ('held', 'partially_released', 'disputed')
       group by eh.org_id, upper(trim(eh.currency))
    )
    select coalesce(l.org_id, t.org_id) as org_id,
           coalesce(l.currency, t.currency) as currency,
           coalesce(t.table_bal, 0)::bigint as expected_minor,
           coalesce(l.ledger_bal, 0)::bigint as actual_minor
      from l full outer join t on t.org_id = l.org_id and t.currency = l.currency
     where coalesce(t.table_bal, 0) <> coalesce(l.ledger_bal, 0)
  loop
    insert into public.wallet_reconciliation_findings (
      run_id, check_kind, severity, org_id, currency, ref_type, ref_id, expected_minor, actual_minor, detail
    )
    values (
      v_run_id, 'escrow_subledger_mismatch', 'high', r.org_id, r.currency::bpchar, 'escrow_holds', r.org_id::text,
      r.expected_minor, r.actual_minor,
      format('hold_prot:%s (%s) subledger mismatch: escrow_holds active=%s vs hold_prot: ledger=%s',
             r.org_id, r.currency, r.expected_minor, r.actual_minor)
    );
    v_escrow_mis_cnt := v_escrow_mis_cnt + 1;
  end loop;

  -- 3. billable_events vs journals check
  for r in
    select be.id, be.org_id, upper(trim(be.currency)) as currency, be.event_key, be.status,
           coalesce(be.amount_minor, 0)::bigint as expected_minor,
           coalesce((
             select sum(le.debit_cents)
               from public.ledger_entries le
               join public.ledger_accounts la on la.id = le.account_id
              where le.journal_id = be.journal_id
                and la.code = public.acct_code('wallet:' || be.org_id::text, upper(trim(be.currency)))
           ), 0)::bigint as actual_minor,
           be.journal_id
      from public.billable_events be
     where (
       be.status in ('captured', 'refunded') and coalesce(be.amount_minor, 0) > 0
       and (
         be.journal_id is null
         or not exists (select 1 from public.journals j where j.id = be.journal_id)
         or coalesce((
              select sum(le.debit_cents)
                from public.ledger_entries le
                join public.ledger_accounts la on la.id = le.account_id
               where le.journal_id = be.journal_id
                 and la.code = public.acct_code('wallet:' || be.org_id::text, upper(trim(be.currency)))
            ), 0) <> be.amount_minor
       )
     )
     or (
       be.status = 'captured' and coalesce(be.amount_minor, 0) = 0 and be.journal_id is not null
     )
     or (
       be.status in ('pending', 'failed', 'released') and be.journal_id is not null
     )
  loop
    insert into public.wallet_reconciliation_findings (
      run_id, check_kind, severity, org_id, currency, ref_type, ref_id, expected_minor, actual_minor, detail
    )
    values (
      v_run_id, 'billable_event_journal_mismatch', 'high', r.org_id, r.currency::bpchar, 'billable_event', r.id::text,
      r.expected_minor, r.actual_minor,
      format('billable_event %s (status=%s) amount=%s vs wallet journal debit=%s (journal=%s)',
             r.event_key, r.status, r.expected_minor, r.actual_minor, r.journal_id)
    );
    v_ev_mis_cnt := v_ev_mis_cnt + 1;
  end loop;

  -- Orphan ev:% wallet journals without captured/refunded billable_events
  for r in
    select j.id as journal_id, le.org_id, upper(trim(le.currency)) as currency,
           j.idempotency_key, sum(le.debit_cents)::bigint as debits
      from public.journals j
      join public.ledger_entries le on le.journal_id = j.id
      join public.ledger_accounts la on la.id = le.account_id
     where j.idempotency_key like 'ev:%'
       and la.code like 'wallet:%'
       and le.debit_cents > 0
       and not exists (
         select 1 from public.billable_events be
          where be.journal_id = j.id and be.status in ('captured', 'refunded')
       )
     group by j.id, le.org_id, upper(trim(le.currency)), j.idempotency_key
  loop
    insert into public.wallet_reconciliation_findings (
      run_id, check_kind, severity, org_id, currency, ref_type, ref_id, expected_minor, actual_minor, detail
    )
    values (
      v_run_id, 'billable_event_journal_mismatch', 'high', r.org_id, r.currency::bpchar, 'journal', r.journal_id::text,
      0, r.debits,
      format('Journal %s (%s) debited wallet %s without matching captured billable_event',
             r.journal_id, r.idempotency_key, r.debits)
    );
    v_ev_mis_cnt := v_ev_mis_cnt + 1;
  end loop;

  -- 4. Settlements vs payment_checkouts & journals (read-only)
  select count(*)::int into v_settle_cnt from public.payment_settlements;
  for r in
    select ps.id as settlement_id, ps.provider, ps.provider_payment_id, ps.checkout_id,
           ps.gross_amount_cents, upper(trim(ps.currency)) as ps_cur,
           chk.org_id, chk.total_amount_cents, upper(trim(chk.currency)) as chk_cur, chk.journal_id
      from public.payment_settlements ps
      left join public.payment_checkouts chk on chk.id = ps.checkout_id
     where chk.id is null
        or chk.journal_id is null
        or not exists (select 1 from public.journals j where j.id = chk.journal_id)
        or chk.total_amount_cents <> ps.gross_amount_cents
        or upper(trim(chk.currency)) <> upper(trim(ps.currency))
  loop
    insert into public.wallet_reconciliation_findings (
      run_id, check_kind, severity, org_id, currency, ref_type, ref_id, expected_minor, actual_minor, detail
    )
    values (
      v_run_id,
      case
        when r.journal_id is null or not exists (select 1 from public.journals j where j.id = r.journal_id) then 'settlement_missing_in_ledger'
        when r.chk_cur <> r.ps_cur then 'settlement_currency_mismatch'
        else 'settlement_amount_mismatch'
      end,
      'high',
      r.org_id,
      r.ps_cur::bpchar,
      'payment_settlement',
      r.settlement_id::text,
      coalesce(r.total_amount_cents, 0),
      r.gross_amount_cents,
      format('Settlement %s (%s): gross=%s %s vs checkout=%s %s journal=%s',
             r.provider_payment_id, r.provider, r.gross_amount_cents, r.ps_cur,
             coalesce(r.total_amount_cents::text, 'NULL'), coalesce(r.chk_cur, 'NULL'), coalesce(r.journal_id::text, 'NULL'))
    );
    v_settle_mis_cnt := v_settle_mis_cnt + 1;
  end loop;

  -- 5. Duplicates: duplicate captured business events or over-refunds
  for r in
    select be.org_id, be.service_code, be.ref_type, be.ref_id::text as ref_id,
           upper(trim(be.currency)) as currency,
           min(coalesce(be.amount_minor, 0))::bigint as expected_minor,
           sum(coalesce(be.amount_minor, 0))::bigint as actual_minor,
           count(*) as cnt
      from public.billable_events be
     where be.ref_type is not null and be.ref_id is not null and be.status in ('captured', 'refunded')
     group by be.org_id, be.service_code, be.ref_type, be.ref_id, upper(trim(be.currency))
    having count(*) > 1
  loop
    insert into public.wallet_reconciliation_findings (
      run_id, check_kind, severity, org_id, currency, ref_type, ref_id, expected_minor, actual_minor, detail
    )
    values (
      v_run_id, 'duplicate_business_event', 'high', r.org_id, r.currency::bpchar, r.ref_type, r.ref_id,
      r.expected_minor, r.actual_minor,
      format('Duplicate captured billable_events (%s rows) for %s %s:%s', r.cnt, r.service_code, r.ref_type, r.ref_id)
    );
    v_dup_cnt := v_dup_cnt + 1;
  end loop;

  for r in
    select be.id, be.org_id, upper(trim(be.currency)) as currency, be.event_key,
           coalesce(be.amount_minor, 0)::bigint as cap_amt,
           greatest(
             be.refunded_minor,
             coalesce((select sum(ber.amount_minor) from public.billable_event_refunds ber where ber.billable_event_id = be.id and ber.status = 'completed'), 0)
           )::bigint as ref_amt
      from public.billable_events be
     where be.amount_minor is not null
       and (
         be.refunded_minor > be.amount_minor
         or coalesce((select sum(ber.amount_minor) from public.billable_event_refunds ber where ber.billable_event_id = be.id and ber.status = 'completed'), 0) > be.amount_minor
       )
  loop
    insert into public.wallet_reconciliation_findings (
      run_id, check_kind, severity, org_id, currency, ref_type, ref_id, expected_minor, actual_minor, detail
    )
    values (
      v_run_id, 'duplicate_refund', 'critical', r.org_id, r.currency::bpchar, 'billable_event', r.id::text,
      r.cap_amt, r.ref_amt,
      format('Over-refund on billable_event %s: captured=%s refunded=%s', r.event_key, r.cap_amt, r.ref_amt)
    );
    v_dup_cnt := v_dup_cnt + 1;
  end loop;

  v_total := v_unbal_cnt + v_neg_wal_cnt + v_hold_mis_cnt + v_escrow_mis_cnt + v_ev_mis_cnt + v_settle_mis_cnt + v_dup_cnt;
  v_summary := jsonb_build_object(
    'ledger_unbalanced', v_unbal_cnt,
    'negative_wallets', v_neg_wal_cnt,
    'hold_subledger_mismatches', v_hold_mis_cnt,
    'escrow_subledger_mismatches', v_escrow_mis_cnt,
    'billable_event_mismatches', v_ev_mis_cnt,
    'settlements_checked', v_settle_cnt,
    'settlement_mismatches', v_settle_mis_cnt,
    'duplicate_discrepancies', v_dup_cnt,
    'total_discrepancies', v_total
  );

  update public.wallet_reconciliation_runs
     set status = case when v_total = 0 then 'clean' else 'discrepancies_found' end,
         discrepancy_count = v_total,
         checks_summary = v_summary
   where id = v_run_id;

  if v_total > 0 then
    perform public.staff_notify(
      null,
      case when exists (select 1 from public.user_roles ur join public.profiles p on p.id = ur.user_id and p.active where ur.role_code = 'finance') then 'finance' else 'admin' end,
      'wallet.reconciliation_alert',
      format('Wallet reconciliation found %s discrepancy(ies)', v_total),
      format('Hold subledgers: %s, Escrow subledgers: %s, Events vs journals: %s, Settlements: %s, Ledger: %s, Duplicates: %s',
             v_hold_mis_cnt, v_escrow_mis_cnt, v_ev_mis_cnt, v_settle_mis_cnt, v_unbal_cnt + v_neg_wal_cnt, v_dup_cnt),
      '/admin/finance/receivables',
      'wallet_reconciliation_run',
      v_run_id::text,
      'wallet-recon:' || v_run_id::text
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'run_id', v_run_id,
    'trigger_source', v_src,
    'status', case when v_total = 0 then 'clean' else 'discrepancies_found' end,
    'discrepancy_count', v_total,
    'summary', v_summary
  );
end $function$;

revoke all on function public.run_daily_wallet_reconciliation(text) from public, anon;
grant execute on function public.run_daily_wallet_reconciliation(text) to authenticated, service_role;

-- Update run_payment_reconciliation() (untouched by 322) to also execute subledger & wallet reconciliation.
create or replace function public.run_payment_reconciliation()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  s payment_settlements;
  chk payment_checkouts;
  v_checked int := 0;
  v_alerts int := 0;
  v_wallet_res jsonb;
begin
  if auth.uid() is not null and not (is_staff() and can('finance', 'view')) then
    raise exception 'FORBIDDEN';
  end if;
  if not pg_try_advisory_xact_lock(hashtext('cron:run_payment_reconciliation')) then
    return jsonb_build_object('skipped', true, 'reason', 'lock_held');
  end if;

  for s in select * from payment_settlements where not reconciled for update loop
    v_checked := v_checked + 1;
    select * into chk from payment_checkouts where id = s.checkout_id;
    if chk.id is null or chk.journal_id is null then
      insert into payment_reconciliation_alerts (provider, provider_payment_id, checkout_id, kind, expected_cents, actual_cents, currency, detail)
      values (s.provider, s.provider_payment_id, s.checkout_id, 'missing_in_ledger', s.gross_amount_cents, 0, s.currency,
              'Settlement ' || s.provider_payment_id || ' has no matching ledger journal');
      v_alerts := v_alerts + 1;
    elsif chk.total_amount_cents <> s.gross_amount_cents then
      insert into payment_reconciliation_alerts (provider, provider_payment_id, checkout_id, kind, expected_cents, actual_cents, currency, detail)
      values (s.provider, s.provider_payment_id, s.checkout_id, 'amount_mismatch', chk.total_amount_cents, s.gross_amount_cents, s.currency,
              format('Checkout expected %s cents, settlement reported %s cents', chk.total_amount_cents, s.gross_amount_cents));
      v_alerts := v_alerts + 1;
    end if;
    update payment_settlements set reconciled = true, reconciled_at = now() where id = s.id;
  end loop;

  v_wallet_res := public.run_daily_wallet_reconciliation(case when auth.uid() is null then 'cron' else 'manual' end);

  return jsonb_build_object(
    'checked', v_checked,
    'alerts_raised', v_alerts,
    'wallet_run_id', v_wallet_res ->> 'run_id',
    'wallet_discrepancies', coalesce((v_wallet_res ->> 'discrepancy_count')::int, 0)
  );
end $function$;

revoke all on function public.run_payment_reconciliation() from public, anon;
grant execute on function public.run_payment_reconciliation() to authenticated, service_role;

do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-wallet-reconciliation') then
      perform cron.unschedule('octopus-wallet-reconciliation');
    end if;
    perform cron.schedule('octopus-wallet-reconciliation', '0 1 * * *', 'select public.run_daily_wallet_reconciliation(''cron'')');
  end if;
end $$;

-- ── 7. Independent Manual Wallet Adjustment Approval (Maker != Checker + Step-up + Staff Approvals) ───────────
create sequence if not exists public.seq_wallet_adjustment;

create table if not exists public.wallet_adjustments (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default ('WADJ-' || lpad(nextval('public.seq_wallet_adjustment')::text, 5, '0')),
  org_id uuid not null references public.organizations(id) on delete restrict,
  currency char(3) not null check (currency in ('USD', 'CNY')),
  direction text not null check (direction in ('credit', 'debit')),
  amount_minor bigint not null check (amount_minor > 0),
  reason text not null check (length(btrim(reason)) between 5 and 1000),
  status text not null default 'requested' check (status in ('requested', 'approved', 'rejected', 'executed')),
  requested_by uuid not null references auth.users(id) on delete restrict,
  requested_at timestamptz not null default now(),
  approved_by uuid references auth.users(id) on delete restrict,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 1000),
  staff_approval_id uuid references public.staff_approvals(id) on delete restrict,
  journal_id uuid references public.journals(id) on delete restrict,
  old_balance_minor bigint,
  new_balance_minor bigint,
  constraint wallet_adjustments_two_person check (approved_by is null or approved_by <> requested_by),
  constraint wallet_adjustments_decision_check check ((status = 'requested') = (approved_by is null and decided_at is null))
);

create index if not exists wallet_adjustments_org_idx on public.wallet_adjustments (org_id, status, requested_at desc);
create index if not exists wallet_adjustments_status_idx on public.wallet_adjustments (status, requested_at desc);

alter table public.wallet_adjustments enable row level security;
revoke all on table public.wallet_adjustments from public, anon, authenticated;
grant all on table public.wallet_adjustments to service_role;
grant usage on sequence public.seq_wallet_adjustment to service_role;
grant select (
  id, code, org_id, currency, direction, amount_minor, reason, status,
  requested_by, requested_at, approved_by, decided_at, decision_note,
  staff_approval_id, journal_id, old_balance_minor, new_balance_minor
) on table public.wallet_adjustments to authenticated;

drop policy if exists wallet_adjustments_staff_read on public.wallet_adjustments;
create policy wallet_adjustments_staff_read on public.wallet_adjustments
  for select to authenticated
  using (
    public.is_staff()
    and (public.can('finance', 'view') or public.can('finance', 'approve'))
  );

create or replace function public.request_wallet_adjustment(
  p_org uuid,
  p_amount_minor bigint,
  p_currency text,
  p_direction text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_cur text := upper(btrim(coalesce(p_currency, public.current_platform_currency())));
  v_dir text := lower(btrim(coalesce(p_direction, '')));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_old_bal bigint;
  v_adj public.wallet_adjustments;
  v_sa public.staff_approvals;
  v_usd bigint;
begin
  if v_uid is null then raise exception 'NOT_SIGNED_IN' using errcode = 'P0001'; end if;
  perform public.require_step_up();
  if not (public.is_staff() and (public.can('finance', 'create') or public.can('finance', 'edit') or public.can('finance', 'approve') or public.is_admin())) then
    raise exception 'FORBIDDEN: Finance permission required to request a wallet adjustment' using errcode = 'P0001';
  end if;
  if p_org is null or not exists (select 1 from public.organizations where id = p_org and archived_at is null) then
    raise exception 'NOT_FOUND: organization not found' using errcode = 'P0001';
  end if;
  if p_amount_minor is null or p_amount_minor <= 0 then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001';
  end if;
  if v_cur not in ('USD', 'CNY') then
    raise exception 'UNSUPPORTED_CURRENCY: %', v_cur using errcode = 'P0001';
  end if;
  if v_dir not in ('credit', 'debit') then
    raise exception 'INVALID_INPUT: direction must be credit or debit' using errcode = 'P0001';
  end if;
  if length(v_reason) < 5 or length(v_reason) > 1000 then
    raise exception 'REASON_REQUIRED: reason must be between 5 and 1000 characters' using errcode = 'P0001';
  end if;

  v_old_bal := public.wallet_balance(p_org, v_cur);
  if v_dir = 'debit' and public.wallet_available(p_org, v_cur) < p_amount_minor then
    raise exception 'WALLET_INSUFFICIENT: available % needed % %', public.wallet_available(p_org, v_cur), p_amount_minor, v_cur using errcode = 'P0001';
  end if;

  insert into public.wallet_adjustments (
    org_id, currency, direction, amount_minor, reason, status, requested_by, old_balance_minor
  )
  values (
    p_org, v_cur::bpchar, v_dir, p_amount_minor, v_reason, 'requested', v_uid, v_old_bal
  )
  returning * into v_adj;

  v_usd := public.staff_approval_usd(p_amount_minor, v_cur);

  insert into public.staff_approvals (
    kind, amount_minor, currency, amount_usd_minor, limit_usd_minor, reason,
    org_id, ref_type, ref_id, details, requested_by
  )
  values (
    'wallet_adjustment', p_amount_minor, v_cur::bpchar, coalesce(v_usd, p_amount_minor), 0, v_reason,
    p_org, 'wallet_adjustment', v_adj.id::text,
    jsonb_build_object('adjustment_code', v_adj.code, 'direction', v_dir, 'old_balance_minor', v_old_bal),
    v_uid
  )
  returning * into v_sa;

  update public.wallet_adjustments set staff_approval_id = v_sa.id where id = v_adj.id;

  perform public.audit(
    'wallet.adjustment_requested', p_org, 'wallet', 'wallet_adjustment', v_adj.id::text,
    jsonb_build_object('status', null, 'balance_minor', v_old_bal),
    jsonb_build_object('status', 'requested', 'code', v_adj.code, 'direction', v_dir, 'amount_minor', p_amount_minor, 'currency', v_cur, 'reason', v_reason, 'staff_approval_id', v_sa.id)
  );

  return jsonb_build_object(
    'ok', true,
    'id', v_adj.id,
    'code', v_adj.code,
    'staff_approval_id', v_sa.id,
    'status', v_adj.status,
    'old_balance_minor', v_old_bal,
    'direction', v_dir,
    'amount_minor', p_amount_minor,
    'currency', v_cur
  );
end $function$;

revoke all on function public.request_wallet_adjustment(uuid, bigint, text, text, text) from public, anon;
grant execute on function public.request_wallet_adjustment(uuid, bigint, text, text, text) to authenticated, service_role;

create or replace function public.decide_wallet_adjustment(
  p_adjustment_id uuid,
  p_approve boolean,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  adj public.wallet_adjustments;
  sa public.staff_approvals;
  v_cur text;
  v_old_bal bigint;
  v_new_bal bigint;
  v_j uuid;
  v_entries jsonb;
begin
  if v_uid is null then raise exception 'NOT_SIGNED_IN' using errcode = 'P0001'; end if;
  perform public.require_step_up();
  if not (public.is_staff() and (public.can('finance', 'approve') or public.is_admin())) then
    raise exception 'FORBIDDEN: Finance approve or Admin permission required' using errcode = 'P0001';
  end if;
  if p_approve is null then
    raise exception 'INVALID_INPUT: p_approve is required' using errcode = 'P0001';
  end if;

  select * into adj from public.wallet_adjustments where id = p_adjustment_id for update;
  if adj.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if adj.status <> 'requested' then
    raise exception 'INVALID_TRANSITION: adjustment is %', adj.status using errcode = 'P0001';
  end if;
  if adj.requested_by = v_uid then
    raise exception 'MAKER_CANNOT_APPROVE: a different Finance/Admin user must decide this adjustment' using errcode = 'P0001';
  end if;

  v_cur := upper(trim(adj.currency));

  if not p_approve then
    if length(coalesce(v_note, '')) < 3 then
      raise exception 'REASON_REQUIRED: provide a rejection note of at least 3 characters' using errcode = 'P0001';
    end if;

    update public.wallet_adjustments
       set status = 'rejected',
           approved_by = v_uid,
           decided_at = now(),
           decision_note = v_note
     where id = adj.id;

    if adj.staff_approval_id is not null then
      select * into sa from public.staff_approvals where id = adj.staff_approval_id for update;
      if sa.id is not null and sa.status = 'waiting' then
        update public.staff_approvals
           set status = 'rejected',
               approved_by = v_uid,
               decided_at = now(),
               decision_note = v_note
         where id = sa.id;
      end if;
    end if;

    perform public.audit(
      'wallet.adjustment_rejected', adj.org_id, 'wallet', 'wallet_adjustment', adj.id::text,
      jsonb_build_object('status', 'requested', 'balance_minor', adj.old_balance_minor),
      jsonb_build_object('status', 'rejected', 'code', adj.code, 'decision_note', v_note, 'approved_by', v_uid)
    );

    return jsonb_build_object(
      'ok', true,
      'id', adj.id,
      'code', adj.code,
      'status', 'rejected',
      'journal_id', null
    );
  end if;

  -- Approve & execute
  perform pg_advisory_xact_lock(hashtext(public.acct_code('wallet:' || adj.org_id::text, v_cur)));
  v_old_bal := public.wallet_balance(adj.org_id, v_cur);

  if adj.direction = 'debit' then
    perform public.assert_wallet_debit_allowed();
    if public.wallet_available(adj.org_id, v_cur) < adj.amount_minor then
      raise exception 'WALLET_INSUFFICIENT: available % needed % %', public.wallet_available(adj.org_id, v_cur), adj.amount_minor, v_cur using errcode = 'P0001';
    end if;
    v_entries := jsonb_build_array(
      jsonb_build_object('account', public.wallet_account(adj.org_id, v_cur), 'debit', adj.amount_minor, 'credit', 0, 'org', adj.org_id),
      jsonb_build_object('account', public.ledger_account(public.acct_code('rev:wallet_adjustments', v_cur), 'Wallet adjustments · ' || v_cur, 'revenue', null, v_cur), 'debit', 0, 'credit', adj.amount_minor)
    );
  else
    -- Credit adjustments continue to work even during emergency stop
    v_entries := jsonb_build_array(
      jsonb_build_object('account', public.refunds_account(v_cur), 'debit', adj.amount_minor, 'credit', 0),
      jsonb_build_object('account', public.wallet_account(adj.org_id, v_cur), 'debit', 0, 'credit', adj.amount_minor, 'org', adj.org_id)
    );
  end if;

  v_j := public.post_journal(
    'Wallet adjustment ' || adj.code || ' (' || adj.direction || ') · ' || adj.reason,
    v_entries,
    'wal-adj:' || adj.id::text,
    'adjustment',
    'adjustment',
    adj.id
  );

  v_new_bal := public.wallet_balance(adj.org_id, v_cur);

  update public.wallet_adjustments
     set status = 'executed',
         approved_by = v_uid,
         decided_at = now(),
         decision_note = v_note,
         journal_id = v_j,
         old_balance_minor = v_old_bal,
         new_balance_minor = v_new_bal
   where id = adj.id;

  if adj.staff_approval_id is not null then
    select * into sa from public.staff_approvals where id = adj.staff_approval_id for update;
    if sa.id is not null and sa.status = 'waiting' then
      update public.staff_approvals
         set status = 'approved',
             approved_by = v_uid,
             decided_at = now(),
             decision_note = v_note,
             executed_at = now(),
             executed_by = v_uid
       where id = sa.id;
    elsif sa.id is not null and sa.status = 'approved' and sa.executed_at is null then
      if sa.approved_by = adj.requested_by then
        raise exception 'MAKER_CANNOT_APPROVE' using errcode = 'P0001';
      end if;
      update public.staff_approvals
         set executed_at = now(),
             executed_by = v_uid
       where id = sa.id;
    end if;
  end if;

  perform public.audit(
    'wallet.adjustment_approved', adj.org_id, 'wallet', 'wallet_adjustment', adj.id::text,
    jsonb_build_object('status', 'requested', 'balance_minor', v_old_bal),
    jsonb_build_object('status', 'executed', 'code', adj.code, 'direction', adj.direction, 'amount_minor', adj.amount_minor, 'currency', v_cur, 'balance_minor', v_new_bal, 'journal_id', v_j, 'approved_by', v_uid, 'note', v_note)
  );

  return jsonb_build_object(
    'ok', true,
    'id', adj.id,
    'code', adj.code,
    'status', 'executed',
    'direction', adj.direction,
    'amount_minor', adj.amount_minor,
    'currency', v_cur,
    'old_balance_minor', v_old_bal,
    'new_balance_minor', v_new_bal,
    'journal_id', v_j
  );
end $function$;

revoke all on function public.decide_wallet_adjustment(uuid, boolean, text) from public, anon;
grant execute on function public.decide_wallet_adjustment(uuid, boolean, text) to authenticated, service_role;
