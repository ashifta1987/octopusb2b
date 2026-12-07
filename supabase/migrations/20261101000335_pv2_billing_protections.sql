-- 335 · Pricing v2 · Billing Protections (Lifetime Trial, Credit-XOR-Fee, Overlap Keys, Payment-Status Separation, Refund Caps, Disputed Rules)
--
-- Scope (extends 322's billable_events without duplicating it; everything dormant/NULL by default):
--   (a) Lifetime trial RFQ allowance per company (`rfq_trial_usage`, `rfq_trial_history`, `trial_duplicate_flags`,
--       `org_service_allowances`): grant once per verified company, survives cancellation/reactivation (history kept),
--       conservative duplicate-company check (registration_no / normalised name+country / tax_id / org_id) flags for review,
--       configurable allowance & reset period independent of billing period (all NULL/off by default).
--   (b) Credit-or-fee-never-both CHECK & guard on RFQ charging (`rfqs` XOR constraints + `core_submit_rfq`,
--       `create_dropship_product_request`, `rfq_reverse_charge`, `cancel_rfq`, `decline_dropship_product_request`):
--       consumes trial OR allowance OR credit XOR fee only when allowances/credits/governed rates are configured
--       (legacy behaviour unchanged while unconfigured); restores exact consumed item on rejection/cancellation;
--       zero deduction for invalid or duplicate submissions.
--   (c) Overlap single-charge keys (`charge_event_keys`) across design §8's 8 pairs (01/50, 05/29, 06/19, 12/13/34,
--       24/32/45, 25/42, 26/43, 47/53) so one business event can be billed at most once across overlapping services.
--   (d) Payment-status separation (`store_orders`, `orders`, `order_status_breakdown` view, guard triggers):
--       stores payment status separately from billing/allocation/fulfilment/refund/settlement; a merchant storefront
--       payment (`merchant_store_payment_status`) NEVER funds the Octopus order (`payment_state` / `fulfilment_gate`).
--   (e) Refund caps (completed + pending) enforced across refund paths not using `refund_event` (`issue_payment_refund`,
--       `decide_finance_approval`, `ds10_refund_cap`/`ds10_refund_execute`, `ds10_reweigh_dispute_decide`,
--       `ds_order_cancel_core`, `finance_act_on_escrow_hold`/`execute_escrow_action_internal`, `refund_capture`,
--       `pool_refund_deposit`, `transition_service_request`) + `pricing_refund_cap_audit()` report.
--   (f) Disputed rollover/proration/refund rules on `commercial_rule_versions` (all NULL/dormant by default pending approval).
--
-- Down: docs/pricing-v2/wip/20261101000335_pv2_billing_protections.down.sql

-- ── 1. (a) Company Identity Normalization, Trial History, Duplicate Flags & Independent Allowances ─────────────
alter table public.organizations
  add column if not exists tax_id text null;

grant select (tax_id) on public.organizations to authenticated;

alter table public.rfq_trial_usage
  add column if not exists registration_no_norm text null,
  add column if not exists tax_id_norm text null,
  add column if not exists company_name_norm text null,
  add column if not exists country_norm char(2) null,
  add column if not exists review_status text not null default 'clear'
    check (review_status in ('clear', 'flagged_review', 'cleared_by_staff', 'denied')),
  add column if not exists duplicate_matched_org_id uuid null references public.organizations(id) on delete set null,
  add column if not exists last_service_status text null,
  add column if not exists suspended_at timestamptz null;

alter table public.rfq_trial_usage drop constraint if exists rfq_trial_usage_flagged_no_allowance;
alter table public.rfq_trial_usage add constraint rfq_trial_usage_flagged_no_allowance
  check (review_status in ('clear', 'cleared_by_staff') or coalesce(allowance_granted, 0) = 0);

create index if not exists rfq_trial_usage_reg_idx
  on public.rfq_trial_usage (registration_no_norm) where registration_no_norm is not null;
create index if not exists rfq_trial_usage_tax_idx
  on public.rfq_trial_usage (tax_id_norm) where tax_id_norm is not null;
create index if not exists rfq_trial_usage_name_country_idx
  on public.rfq_trial_usage (company_name_norm, country_norm) where company_name_norm is not null;

create table if not exists public.rfq_trial_history (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  event_type text not null check (
    event_type in (
      'granted', 'consumed', 'restored', 'service_cancelled',
      'service_reactivated', 'flagged_duplicate', 'review_cleared', 'review_denied'
    )
  ),
  ref_type text null,
  ref_id text null,
  detail jsonb not null default '{}'::jsonb,
  actor_id uuid null references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists rfq_trial_history_org_idx on public.rfq_trial_history (org_id, created_at desc);

alter table public.rfq_trial_history enable row level security;
revoke all on table public.rfq_trial_history from public, anon, authenticated;
grant all on table public.rfq_trial_history to service_role;
grant select on table public.rfq_trial_history to authenticated;

drop policy if exists rfq_trial_history_staff_read on public.rfq_trial_history;
create policy rfq_trial_history_staff_read on public.rfq_trial_history
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
  );

create or replace function public.guard_rfq_trial_usage_no_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'TRIAL_HISTORY_IMMUTABLE: lifetime rfq_trial_usage records cannot be deleted';
end $$;

revoke all on function public.guard_rfq_trial_usage_no_delete() from public, anon, authenticated;
grant execute on function public.guard_rfq_trial_usage_no_delete() to service_role;

drop trigger if exists trg_guard_rfq_trial_usage_del on public.rfq_trial_usage;
create trigger trg_guard_rfq_trial_usage_del
  before delete on public.rfq_trial_usage
  for each row execute function public.guard_rfq_trial_usage_no_delete();

create table if not exists public.trial_duplicate_flags (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  matched_org_id uuid not null references public.organizations(id) on delete cascade,
  match_reasons text[] not null check (cardinality(match_reasons) >= 1),
  registration_no_norm text null,
  tax_id_norm text null,
  company_name_norm text null,
  country_norm char(2) null,
  status text not null default 'pending_review' check (status in ('pending_review', 'approved_distinct', 'confirmed_duplicate')),
  reviewed_by uuid null references auth.users(id) on delete set null,
  reviewed_at timestamptz null,
  review_note text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint trial_dup_flags_diff_org check (org_id <> matched_org_id)
);

create unique index if not exists trial_dup_flags_pair_uniq
  on public.trial_duplicate_flags (org_id, matched_org_id);
create index if not exists trial_dup_flags_status_idx
  on public.trial_duplicate_flags (status, created_at desc);

alter table public.trial_duplicate_flags enable row level security;
revoke all on table public.trial_duplicate_flags from public, anon, authenticated;
grant all on table public.trial_duplicate_flags to service_role;
grant select on table public.trial_duplicate_flags to authenticated;

drop policy if exists trial_duplicate_flags_staff_read on public.trial_duplicate_flags;
create policy trial_duplicate_flags_staff_read on public.trial_duplicate_flags
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing', 'view') or public.can('finance', 'view') or public.can('customers', 'view') or public.is_admin())
  );

-- Pure normalization helpers (M321-safe: granted to authenticated, service_role)
create or replace function public.normalize_company_name(p_name text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(
    regexp_replace(
      regexp_replace(
        lower(btrim(coalesce(p_name, ''))),
        '\m(llc|ltd|limited|inc|incorporated|corp|corporation|co|gmbh|fzco|fze|pjsc|plc|sarl|bv|pty)\M',
        '',
        'gi'
      ),
      '[^a-z0-9]+',
      '',
      'g'
    ),
    ''
  );
$$;

revoke all on function public.normalize_company_name(text) from public, anon;
grant execute on function public.normalize_company_name(text) to authenticated, service_role;

create or replace function public.normalize_identity_token(p_val text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(upper(regexp_replace(btrim(coalesce(p_val, '')), '[^A-Za-z0-9]', '', 'g')), '');
$$;

revoke all on function public.normalize_identity_token(text) from public, anon;
grant execute on function public.normalize_identity_token(text) to authenticated, service_role;

-- Lifetime trial grant RPC (verified orgs only; never grants twice; conservative duplicate check flags for review)
create or replace function public.grant_rfq_trial_allowance(
  p_org_id uuid,
  p_allowance integer default null,
  p_tax_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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

  -- Resolve configured allowance (all NULL/off by default unless explicitly configured)
  v_allowance := coalesce(
    p_allowance,
    (select srv.trial_allowance_lifetime from public.service_rate_versions srv
      where srv.service_code = 'rfq' and srv.status = 'active'
        and (srv.effective_from is null or srv.effective_from <= now())
        and (srv.effective_to is null or srv.effective_to > now())
      order by srv.effective_from desc nulls last, srv.version desc limit 1),
    (select crv.rfq_trial_allowance_lifetime from public.commercial_rule_versions crv
      where crv.status = 'active'
        and (crv.effective_from is null or crv.effective_from <= now())
        and (crv.effective_to is null or crv.effective_to > now())
      order by crv.effective_from desc nulls last, crv.version desc limit 1)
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
end $$;

revoke all on function public.grant_rfq_trial_allowance(uuid, integer, text) from public, anon;
grant execute on function public.grant_rfq_trial_allowance(uuid, integer, text) to authenticated, service_role;

create or replace function public.decide_trial_duplicate_flag(
  p_flag_id uuid,
  p_approve_distinct boolean,
  p_note text,
  p_allowance integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
    (select srv.trial_allowance_lifetime from public.service_rate_versions srv where srv.service_code = 'rfq' and srv.status = 'active' order by srv.version desc limit 1),
    (select crv.rfq_trial_allowance_lifetime from public.commercial_rule_versions crv where crv.status = 'active' order by crv.version desc limit 1)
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
end $$;

revoke all on function public.decide_trial_duplicate_flag(uuid, boolean, text, integer) from public, anon;
grant execute on function public.decide_trial_duplicate_flag(uuid, boolean, text, integer) to authenticated, service_role;

-- Preserve lifetime trial history across company_services & subscriptions cancellation/reactivation
create or replace function public.trg_preserve_rfq_trial_on_lifecycle()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid := new.org_id;
  v_old_st text := old.status;
  v_new_st text := new.status;
begin
  if v_old_st is distinct from v_new_st and exists (select 1 from public.rfq_trial_usage where org_id = v_org) then
    if v_new_st in ('off', 'paused', 'cancelled') then
      update public.rfq_trial_usage
         set last_service_status = v_new_st,
             suspended_at = now(),
             updated_at = now()
       where org_id = v_org;
      insert into public.rfq_trial_history (org_id, event_type, ref_type, ref_id, detail)
      values (v_org, 'service_cancelled', tg_table_name, v_org::text, jsonb_build_object('from', v_old_st, 'to', v_new_st));
    elsif v_old_st in ('off', 'paused', 'cancelled') and v_new_st in ('on', 'active', 'trialing') then
      update public.rfq_trial_usage
         set last_service_status = v_new_st,
             suspended_at = null,
             updated_at = now()
       where org_id = v_org;
      insert into public.rfq_trial_history (org_id, event_type, ref_type, ref_id, detail)
      values (v_org, 'service_reactivated', tg_table_name, v_org::text, jsonb_build_object('from', v_old_st, 'to', v_new_st));
    end if;
  end if;
  return new;
end $$;

revoke all on function public.trg_preserve_rfq_trial_on_lifecycle() from public, anon, authenticated;
grant execute on function public.trg_preserve_rfq_trial_on_lifecycle() to service_role;

drop trigger if exists trg_rfq_trial_preserve_company_services on public.company_services;
create trigger trg_rfq_trial_preserve_company_services
  after update of status on public.company_services
  for each row execute function public.trg_preserve_rfq_trial_on_lifecycle();

drop trigger if exists trg_rfq_trial_preserve_subscriptions on public.subscriptions;
create trigger trg_rfq_trial_preserve_subscriptions
  after update of status on public.subscriptions
  for each row execute function public.trg_preserve_rfq_trial_on_lifecycle();

-- Independent allowance configuration & independent reset period helper (ignores billing period)
create or replace function public.configure_org_service_allowance(
  p_org_id uuid,
  p_service_code text,
  p_allowance_limit integer,
  p_reset_period text default 'none',
  p_plan_code text default null,
  p_period_start timestamptz default now()
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_svc text := lower(btrim(coalesce(p_service_code, '')));
  v_reset text := lower(btrim(coalesce(p_reset_period, 'none')));
  v_start timestamptz := coalesce(p_period_start, now());
  v_end timestamptz;
  v_id uuid;
begin
  if v_uid is not null and not (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing', 'approve') or public.can('finance', 'approve') or public.is_admin())
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_org_id is null then raise exception 'NO_ORG' using errcode = 'P0001'; end if;
  if v_svc = '' then raise exception 'SERVICE_REQUIRED' using errcode = 'P0001'; end if;
  if p_allowance_limit is not null and p_allowance_limit < 0 then raise exception 'INVALID_ALLOWANCE' using errcode = 'P0001'; end if;
  if v_reset not in ('none', 'daily', 'weekly', 'monthly', 'quarterly', 'annual', 'lifetime') then
    raise exception 'INVALID_RESET_PERIOD: %', p_reset_period using errcode = 'P0001';
  end if;

  v_end := case v_reset
    when 'daily' then v_start + interval '1 day'
    when 'weekly' then v_start + interval '7 days'
    when 'monthly' then v_start + interval '1 month'
    when 'quarterly' then v_start + interval '3 months'
    when 'annual' then v_start + interval '1 year'
    else null
  end;

  insert into public.org_service_allowances (
    org_id, service_code, plan_code, allowance_limit, used_count,
    reset_period, allowance_period_start, allowance_period_end, independent_of_billing_period, updated_at
  )
  values (
    p_org_id, v_svc, nullif(btrim(coalesce(p_plan_code, '')), ''), p_allowance_limit, 0,
    v_reset, v_start, v_end, true, now()
  )
  on conflict (org_id, service_code) do update
    set plan_code = excluded.plan_code,
        allowance_limit = excluded.allowance_limit,
        reset_period = excluded.reset_period,
        allowance_period_start = excluded.allowance_period_start,
        allowance_period_end = excluded.allowance_period_end,
        independent_of_billing_period = true,
        updated_at = now()
  returning id into v_id;

  return v_id;
end $$;

revoke all on function public.configure_org_service_allowance(uuid, text, integer, text, text, timestamptz) from public, anon;
grant execute on function public.configure_org_service_allowance(uuid, text, integer, text, text, timestamptz) to authenticated, service_role;

create or replace function public._refresh_org_service_allowance(
  p_org_id uuid,
  p_service_code text,
  p_as_of timestamptz default now()
)
returns public.org_service_allowances
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.org_service_allowances;
  v_as_of timestamptz := coalesce(p_as_of, now());
  v_iv interval;
  v_next_start timestamptz;
begin
  select * into v_row
    from public.org_service_allowances
   where org_id = p_org_id and service_code = lower(btrim(p_service_code))
   for update;

  if v_row.id is null then
    return null;
  end if;

  if v_row.reset_period in ('daily', 'weekly', 'monthly', 'quarterly', 'annual')
     and v_row.allowance_period_end is not null
     and v_as_of >= v_row.allowance_period_end then
    v_iv := case v_row.reset_period
      when 'daily' then interval '1 day'
      when 'weekly' then interval '7 days'
      when 'monthly' then interval '1 month'
      when 'quarterly' then interval '3 months'
      when 'annual' then interval '1 year'
    end;
    v_next_start := v_row.allowance_period_end;
    while (v_next_start + v_iv) <= v_as_of loop
      v_next_start := v_next_start + v_iv;
    end loop;

    update public.org_service_allowances
       set used_count = 0,
           allowance_period_start = v_next_start,
           allowance_period_end = v_next_start + v_iv,
           updated_at = now()
     where id = v_row.id
     returning * into v_row;
  end if;

  return v_row;
end $$;

revoke all on function public._refresh_org_service_allowance(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public._refresh_org_service_allowance(uuid, text, timestamptz) to service_role;

-- ── 2. (c) Overlap Single-Charge Keys (`charge_event_keys`) ───────────────────────────────────────────────────
create table if not exists public.charge_event_keys (
  id uuid primary key default gen_random_uuid(),
  charge_key text not null,
  overlap_group text not null check (
    overlap_group in ('01/50', '05/29', '06/19', '12/13/34', '24/32/45', '25/42', '26/43', '47/53', 'custom')
  ),
  org_id uuid not null references public.organizations(id) on delete restrict,
  winning_service_code text not null,
  billable_event_id uuid null references public.billable_events(id) on delete set null,
  ref_type text not null,
  ref_id text not null,
  status text not null default 'active' check (status in ('active', 'released', 'voided')),
  created_by uuid null references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  released_at timestamptz null
);

create unique index if not exists charge_event_keys_active_uniq
  on public.charge_event_keys (charge_key) where status = 'active';
create index if not exists charge_event_keys_org_idx
  on public.charge_event_keys (org_id, overlap_group, created_at desc);

alter table public.charge_event_keys enable row level security;
revoke all on table public.charge_event_keys from public, anon, authenticated;
grant all on table public.charge_event_keys to service_role;
grant select on table public.charge_event_keys to authenticated;

drop policy if exists charge_event_keys_staff_read on public.charge_event_keys;
create policy charge_event_keys_staff_read on public.charge_event_keys
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
  );

create or replace function public.canonical_overlap_charge_key(
  p_overlap_group text,
  p_ref_id text,
  p_sub_key text default null
)
returns text
language sql
immutable
set search_path = public
as $$
  select case btrim(coalesce(p_overlap_group, ''))
    when '01/50' then '01_50:rfq:' || btrim(p_ref_id)
    when '05/29' then '05_29:count_qc:' || btrim(p_ref_id)
    when '06/19' then '06_19:audit:' || btrim(p_ref_id)
    when '12/13/34' then '12_13_34:pack:' || btrim(p_ref_id)
    when '24/32/45' then '24_32_45:storage:' || btrim(p_ref_id) || coalesce(':' || nullif(btrim(coalesce(p_sub_key, '')), ''), '')
    when '25/42' then '25_42:pick_first:' || btrim(p_ref_id)
    when '26/43' then '26_43:pick_extra:' || btrim(p_ref_id)
    when '47/53' then '47_53:sub:' || btrim(p_ref_id) || coalesce(':' || nullif(btrim(coalesce(p_sub_key, '')), ''), '')
    else 'custom:' || btrim(p_ref_id) || coalesce(':' || nullif(btrim(coalesce(p_sub_key, '')), ''), '')
  end;
$$;

revoke all on function public.canonical_overlap_charge_key(text, text, text) from public, anon;
grant execute on function public.canonical_overlap_charge_key(text, text, text) to authenticated, service_role;

create or replace function public.claim_charge_event_key(
  p_charge_key text,
  p_overlap_group text,
  p_org_id uuid,
  p_service_code text,
  p_ref_type text,
  p_ref_id text,
  p_billable_event_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := nullif(btrim(coalesce(p_charge_key, '')), '');
  v_ex public.charge_event_keys;
  v_new public.charge_event_keys;
begin
  if v_key is null then raise exception 'CHARGE_KEY_REQUIRED' using errcode = 'P0001'; end if;
  if p_org_id is null then raise exception 'NO_ORG' using errcode = 'P0001'; end if;

  perform pg_advisory_xact_lock(hashtext('chk_key:' || v_key));

  select * into v_ex from public.charge_event_keys where charge_key = v_key and status = 'active' for update;
  if v_ex.id is not null then
    if v_ex.org_id = p_org_id
       and p_billable_event_id is not null
       and v_ex.billable_event_id = p_billable_event_id then
      return jsonb_build_object('claimed', false, 'idempotent', true, 'id', v_ex.id, 'charge_key', v_ex.charge_key);
    end if;
    raise exception 'OVERLAP_ALREADY_CHARGED: overlap group % event % already claimed by %',
      v_ex.overlap_group, v_ex.charge_key, v_ex.winning_service_code using errcode = 'P0001';
  end if;

  insert into public.charge_event_keys (
    charge_key, overlap_group, org_id, winning_service_code, billable_event_id, ref_type, ref_id, status, created_by
  )
  values (
    v_key, p_overlap_group, p_org_id, p_service_code, p_billable_event_id, p_ref_type, p_ref_id, 'active', auth.uid()
  )
  returning * into v_new;

  return jsonb_build_object('claimed', true, 'idempotent', false, 'id', v_new.id, 'charge_key', v_new.charge_key);
end $$;

revoke all on function public.claim_charge_event_key(text, text, uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.claim_charge_event_key(text, text, uuid, text, text, text, uuid) to service_role;

create or replace function public.release_charge_event_key(
  p_charge_key text,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.charge_event_keys
     set status = 'released',
         released_at = now()
   where charge_key = btrim(coalesce(p_charge_key, ''))
     and status = 'active';
end $$;

revoke all on function public.release_charge_event_key(text, text) from public, anon, authenticated;
grant execute on function public.release_charge_event_key(text, text) to service_role;

create or replace function public.pay_event_with_overlap_key(
  p_overlap_group text,
  p_overlap_ref text,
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
  p_division_id uuid default null,
  p_sub_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_chk_key text := public.canonical_overlap_charge_key(p_overlap_group, p_overlap_ref, p_sub_key);
  v_pay jsonb;
  v_ev_id uuid;
begin
  perform public.claim_charge_event_key(
    v_chk_key, p_overlap_group, p_org, p_service_code,
    coalesce(p_ref_type, p_overlap_group), coalesce(p_ref_id::text, p_overlap_ref), null
  );

  v_pay := public.pay_event(
    p_event_key, p_org, p_currency, p_service_code, p_amount_minor,
    p_mode, p_ref_type, p_ref_id, p_memo, p_kind, p_stream, p_division_id
  );
  v_ev_id := nullif(v_pay ->> 'event_id', '')::uuid;

  update public.charge_event_keys
     set billable_event_id = coalesce(v_ev_id, billable_event_id)
   where charge_key = v_chk_key and status = 'active';

  return v_pay || jsonb_build_object('overlap_charge_key', v_chk_key, 'overlap_group', p_overlap_group);
end $$;

revoke all on function public.pay_event_with_overlap_key(text, text, text, uuid, text, text, bigint, text, text, uuid, text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.pay_event_with_overlap_key(text, text, text, uuid, text, text, bigint, text, text, uuid, text, text, text, uuid, text) to service_role;

-- Overlap guards on warehouse counts (05/29) & dropship material usage (12/13/34)
create or replace function public.trg_guard_wh_counts_overlap()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid;
  v_key text;
begin
  if new.qc_covered_order_id is not null then
    new.billable := false;
    return new;
  end if;
  if coalesce(new.billable, false) then
    select a.org_id into v_org
      from public.wh_asn_lines al join public.wh_asns a on a.id = al.asn_id
     where al.id = new.line_id;
    if v_org is not null then
      v_key := public.canonical_overlap_charge_key('05/29', new.id::text, null);
      perform public.claim_charge_event_key(v_key, '05/29', v_org, 'wh_count', 'wh_count', new.id::text, null);
    end if;
  end if;
  return new;
end $$;

revoke all on function public.trg_guard_wh_counts_overlap() from public, anon, authenticated;
grant execute on function public.trg_guard_wh_counts_overlap() to service_role;

drop trigger if exists trg_guard_wh_counts_overlap on public.wh_counts;
create trigger trg_guard_wh_counts_overlap
  before insert or update on public.wh_counts
  for each row execute function public.trg_guard_wh_counts_overlap();

create or replace function public.trg_guard_wh_material_overlap()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_src text;
  v_so uuid;
begin
  if new.org_id is not null and new.order_id is not null then
    select source, store_order_id into v_src, v_so from public.wh_orders where id = new.order_id;
    if v_src = 'dropship' or v_so is not null then
      raise exception 'OVERLAP_ALREADY_CHARGED: dropship orders bill packaging under 13/43, never 3PL wh_material_usage (34)' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

revoke all on function public.trg_guard_wh_material_overlap() from public, anon, authenticated;
grant execute on function public.trg_guard_wh_material_overlap() to service_role;

drop trigger if exists trg_guard_wh_material_overlap on public.wh_material_usage;
create trigger trg_guard_wh_material_overlap
  before insert on public.wh_material_usage
  for each row execute function public.trg_guard_wh_material_overlap();

-- ── 3. (b) Credit-or-Fee-Never-Both CHECKs + RFQ Charging/Restoration Wiring ─────────────────────────────────
alter table public.rfqs
  add column if not exists trial_consumed boolean not null default false,
  add column if not exists credit_consumed integer not null default 0 check (credit_consumed in (0, 1)),
  add column if not exists charge_restored_at timestamptz null,
  add column if not exists billable_event_id uuid null references public.billable_events(id) on delete set null;

revoke select (billable_event_id) on public.rfqs from public, anon, authenticated;
grant select (trial_consumed, credit_consumed, charge_restored_at) on public.rfqs to authenticated;

alter table public.rfqs drop constraint if exists rfqs_credit_xor_fee_check;
alter table public.rfqs add constraint rfqs_credit_xor_fee_check
  check (not (credit_consumed > 0 and coalesce(fee_minor, 0) > 0));

alter table public.rfqs drop constraint if exists rfqs_trial_xor_credit_fee_check;
alter table public.rfqs add constraint rfqs_trial_xor_credit_fee_check
  check (not (trial_consumed and (credit_consumed > 0 or coalesce(fee_minor, 0) > 0)));

alter table public.rfqs drop constraint if exists rfqs_billing_mode_shape_check;
alter table public.rfqs add constraint rfqs_billing_mode_shape_check check (
  billing_mode is null
  or (billing_mode = 'trial' and credit_consumed = 0 and coalesce(fee_minor, 0) = 0)
  or (billing_mode = 'credit' and credit_consumed > 0 and coalesce(fee_minor, 0) = 0 and not trial_consumed)
  or (billing_mode = 'fee' and credit_consumed = 0 and not trial_consumed and coalesce(fee_minor, 0) > 0)
  or (billing_mode in ('free', 'quote_required') and credit_consumed = 0 and not trial_consumed and coalesce(fee_minor, 0) = 0)
);

-- Updated core_submit_rfq: validation & idempotency first; consumes trial/allowance OR credit XOR fee
-- Composes cleanly on top of 332 (`_pricing_calc_b_rfq_sample` + `_pricing_resolve_contract_rate` + `_pricing_is_row_effective`),
-- keeping legacy `current_service_price` fallback byte-identical while unconfigured.
create or replace function public.core_submit_rfq(
  p_org uuid,
  p_actor uuid,
  p_title text,
  p_quantity integer,
  p_details text,
  p_product uuid,
  p_destination_country text,
  p_destination_city text,
  p_target_price_minor bigint,
  p_incoterm text,
  p_idem text,
  p_source text default null::text,
  p_needed_by date default null::date
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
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

  v_has_rate := (
    (public._pricing_resolve_contract_rate(p_org, 'rfq', null, null, p_destination_country, p_product, 'SRC', now(), false)).id is not null
    or exists (
      select 1 from public.service_rate_versions s
       where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
         and s.service_code = 'rfq' and s.currency = v_cur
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
        'org_id', p_org, 'request_kind', 'rfq', 'currency', v_cur, 'country', p_destination_country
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

revoke all on function public.core_submit_rfq(uuid, uuid, text, integer, text, uuid, text, text, bigint, text, text, text, date) from public, anon, authenticated;
grant execute on function public.core_submit_rfq(uuid, uuid, text, integer, text, uuid, text, text, bigint, text, text, text, date) to service_role;

create or replace function public.create_dropship_product_request(
  p_title text,
  p_product_link text default null::text,
  p_category text default null::text,
  p_target_landed_cents bigint default null::bigint,
  p_monthly_volume_band text default null::text,
  p_ship_to_countries text[] default '{}'::text[],
  p_wants_brand boolean default false,
  p_notes text default null::text,
  p_images text[] default '{}'::text[],
  p_idem text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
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

  v_has_rate := (
    (public._pricing_resolve_contract_rate(v_org, 'dropship_request', null, null, v_main_country, null, 'SRC', now(), false)).id is not null
    or exists (
      select 1 from public.service_rate_versions s
       where public._pricing_is_row_effective(s.status, s.approved_by, s.effective_from, s.effective_to, now(), false)
         and s.service_code = 'dropship_request' and s.currency = 'USD'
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
        'org_id', v_org, 'request_kind', 'dropship_request', 'currency', 'USD', 'country', v_main_country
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

revoke all on function public.create_dropship_product_request(text, text, text, bigint, text, text[], boolean, text, text[], text) from public, anon;
grant execute on function public.create_dropship_product_request(text, text, text, bigint, text, text[], boolean, text, text[], text) to authenticated, service_role;

-- Internal exact XOR restoration on RFQ rejection / cancellation
create or replace function public.rfq_reverse_charge(
  p_rfq_id uuid,
  p_reason text default 'RFQ cancelled or rejected'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rfq public.rfqs;
  v_ev public.billable_events;
  v_restored_kind text := 'none';
  v_refund_res jsonb;
  v_reason text := left(coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'RFQ cancelled or rejected'), 300);
begin
  select * into v_rfq from public.rfqs where id = p_rfq_id for update;
  if v_rfq.id is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;

  if v_rfq.charge_restored_at is not null then
    return jsonb_build_object('ok', true, 'already_restored', true, 'rfq_id', v_rfq.id, 'restored_kind', 'already_restored');
  end if;

  if v_rfq.billable_event_id is not null then
    select * into v_ev from public.billable_events where id = v_rfq.billable_event_id for update;
  else
    select * into v_ev from public.billable_events where ref_type = 'rfq' and ref_id = v_rfq.id order by created_at desc limit 1 for update;
  end if;

  if v_rfq.trial_consumed then
    if coalesce(v_rfq.paid_via, '') = 'trial' then
      update public.rfq_trial_usage
         set used_count = greatest(0, used_count - 1),
             updated_at = now()
       where org_id = v_rfq.org_id;
      insert into public.rfq_trial_history (org_id, event_type, ref_type, ref_id, detail, actor_id)
      values (v_rfq.org_id, 'restored', 'rfq', v_rfq.id::text, jsonb_build_object('reason', v_reason), auth.uid());
      v_restored_kind := 'trial';
    elsif coalesce(v_rfq.paid_via, '') = 'allowance' then
      update public.org_service_allowances
         set used_count = greatest(0, used_count - 1),
             updated_at = now()
       where org_id = v_rfq.org_id
         and service_code in ('rfq', 'dropship_request')
         and used_count > 0;
      v_restored_kind := 'allowance';
    end if;
    if v_ev.id is not null and v_ev.status in ('pending', 'captured') then
      update public.billable_events set status = 'released', updated_at = now() where id = v_ev.id;
    end if;
  elsif v_rfq.credit_consumed > 0 then
    insert into public.rfq_credit_balances (org_id, credits_remaining, updated_at)
    values (v_rfq.org_id, v_rfq.credit_consumed, now())
    on conflict (org_id) do update
      set credits_remaining = public.rfq_credit_balances.credits_remaining + excluded.credits_remaining,
          updated_at = now();
    insert into public.rfq_credit_ledger (org_id, delta, reason, ref_type, ref_id, billable_event_id, created_by)
    values (v_rfq.org_id, v_rfq.credit_consumed, 'Restored: ' || v_reason, 'rfq', v_rfq.id::text, v_ev.id, auth.uid());
    if v_ev.id is not null and v_ev.status in ('pending', 'captured') then
      update public.billable_events set status = 'released', updated_at = now() where id = v_ev.id;
    end if;
    v_restored_kind := 'credit';
  elsif v_ev.id is not null and v_ev.status = 'captured' and coalesce(v_ev.amount_minor, 0) > 0 then
    v_refund_res := public.refund_event(v_ev.event_key, v_ev.amount_minor, 'rfq-cancel:' || v_rfq.id::text, v_reason);
    v_restored_kind := 'fee';
  elsif v_ev.id is not null and v_ev.status = 'pending' then
    update public.billable_events set status = 'released', updated_at = now() where id = v_ev.id;
    v_restored_kind := 'pending_released';
  end if;

  perform public.release_charge_event_key(public.canonical_overlap_charge_key('01/50', v_rfq.id::text, null), v_reason);
  update public.rfqs set charge_restored_at = now(), updated_at = now() where id = v_rfq.id;

  return jsonb_build_object(
    'ok', true,
    'already_restored', false,
    'rfq_id', v_rfq.id,
    'restored_kind', v_restored_kind,
    'refund', v_refund_res
  );
end $$;

revoke all on function public.rfq_reverse_charge(uuid, text) from public, anon, authenticated;
grant execute on function public.rfq_reverse_charge(uuid, text) to service_role;

create or replace function public.cancel_rfq(
  p_rfq_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_rfq public.rfqs;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_rev jsonb;
begin
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'REASON_REQUIRED: enter why the RFQ is cancelled' using errcode = 'P0001';
  end if;

  select * into v_rfq from public.rfqs where id = p_rfq_id for update;
  if v_rfq.id is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;

  if v_uid is not null and not (
    v_rfq.org_id in (select public.my_org_ids())
    or (public.is_staff() and not public.distributor_restricted() and (public.can('requests', 'edit') or public.can('finance', 'approve') or public.is_admin()))
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if v_rfq.status not in ('draft'::rfq_status, 'submitted'::rfq_status, 'assigned'::rfq_status, 'quoting'::rfq_status, 'quoted'::rfq_status) then
    raise exception 'INVALID_STATE: only open RFQs can be cancelled (got %)', v_rfq.status using errcode = 'P0001';
  end if;

  update public.rfqs set status = 'cancelled'::rfq_status, updated_at = now() where id = p_rfq_id;
  v_rev := public.rfq_reverse_charge(p_rfq_id, v_reason);

  perform public.log_status('rfq', p_rfq_id, v_rfq.status::text, 'cancelled', v_reason);
  perform public.write_audit('rfq.cancelled', 'rfqs', p_rfq_id::text, jsonb_build_object('from', v_rfq.status::text, 'reason', v_reason, 'restored_kind', v_rev ->> 'restored_kind'));

  return jsonb_build_object('ok', true, 'rfq_id', p_rfq_id, 'rfq_code', v_rfq.code, 'status', 'cancelled', 'restoration', v_rev);
end $$;

revoke all on function public.cancel_rfq(uuid, text) from public, anon;
grant execute on function public.cancel_rfq(uuid, text) to authenticated, service_role;

create or replace function public.decline_dropship_product_request(p_rfq_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_rfq public.rfqs;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_rev jsonb;
begin
  if auth.uid() is null or not (
    is_staff() and not distributor_restricted()
    and (dropship_can_edit(division_id_of('DS')) or (in_division(division_id_of('SRC')) and can('requests', 'edit')))
  ) then
    raise exception 'FORBIDDEN';
  end if;
  if v_reason is null then raise exception 'REASON_REQUIRED: enter why the request is declined'; end if;
  select r.* into v_rfq from public.rfqs r join public.dropship_product_requests d on d.rfq_id = r.id where r.id = p_rfq_id for update of r;
  if v_rfq.id is null then raise exception 'NOT_FOUND'; end if;
  if v_rfq.status not in ('submitted'::rfq_status, 'assigned'::rfq_status, 'quoting'::rfq_status, 'quoted'::rfq_status) then
    raise exception 'INVALID_STATE: only open requests can be declined';
  end if;
  update public.rfqs set status = 'cancelled'::rfq_status, updated_at = now() where id = p_rfq_id;
  v_rev := public.rfq_reverse_charge(p_rfq_id, 'Declined: ' || v_reason);
  perform public.log_status('rfq', p_rfq_id, v_rfq.status::text, 'cancelled', 'dropship_staff');
  perform write_audit('dropship_request.declined', 'rfqs', p_rfq_id::text,
    jsonb_build_object('rfq_code', v_rfq.code, 'from', v_rfq.status::text, 'reason', v_reason, 'restored_kind', v_rev ->> 'restored_kind'));
  return jsonb_build_object('rfq_id', p_rfq_id, 'rfq_code', v_rfq.code, 'status', 'cancelled', 'restoration', v_rev);
end $function$;

revoke all on function public.decline_dropship_product_request(uuid, text) from public, anon;
grant execute on function public.decline_dropship_product_request(uuid, text) to authenticated, service_role;

-- ── 4. (d) Payment-Status Separation (store_orders, orders, guards, view) ──────────────────────────────────────
alter table public.store_orders
  add column if not exists billing_state text not null default 'unbilled'
    check (billing_state in ('unbilled', 'proforma_issued', 'invoiced', 'voided')),
  add column if not exists allocation_state text not null default 'unallocated'
    check (allocation_state in ('unallocated', 'allocated', 'released')),
  add column if not exists fulfilment_gate text not null default 'locked'
    check (fulfilment_gate in ('locked', 'unlocked', 'overridden')),
  add column if not exists refund_state text not null default 'none'
    check (refund_state in ('none', 'partial', 'full')),
  add column if not exists settlement_state text not null default 'unsettled'
    check (settlement_state in ('unsettled', 'held_in_escrow', 'settled', 'reversed')),
  add column if not exists merchant_store_payment_status text null
    check (merchant_store_payment_status is null or merchant_store_payment_status in ('unpaid', 'authorized', 'paid', 'partially_paid', 'refunded', 'voided', 'unknown'));

grant select (
  billing_state, allocation_state, fulfilment_gate, refund_state, settlement_state, merchant_store_payment_status
) on public.store_orders to authenticated;

alter table public.orders
  add column if not exists billing_state text not null default 'unbilled'
    check (billing_state in ('unbilled', 'proforma_issued', 'invoiced', 'voided')),
  add column if not exists payment_state text not null default 'unpaid'
    check (payment_state in ('unpaid', 'pending_settlement', 'held_in_escrow', 'part_paid', 'paid', 'credited', 'refunded')),
  add column if not exists allocation_state text not null default 'unallocated'
    check (allocation_state in ('unallocated', 'allocated', 'released')),
  add column if not exists fulfilment_gate text not null default 'locked'
    check (fulfilment_gate in ('locked', 'unlocked', 'overridden')),
  add column if not exists refund_state text not null default 'none'
    check (refund_state in ('none', 'partial', 'full')),
  add column if not exists settlement_state text not null default 'unsettled'
    check (settlement_state in ('unsettled', 'held_in_escrow', 'settled', 'reversed'));

grant select (
  billing_state, payment_state, allocation_state, fulfilment_gate, refund_state, settlement_state
) on public.orders to authenticated;

-- Backfill existing rows cleanly without modifying legacy state columns
update public.store_orders so
   set billing_state = case
         when exists (select 1 from public.dropship_order_intake x join public.documents d on d.id = x.invoice_id where x.store_order_id = so.id and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')) then 'invoiced'
         else 'unbilled'
       end,
       fulfilment_gate = case when so.payment_state in ('paid', 'held') then 'unlocked' else 'locked' end,
       refund_state = case when so.payment_state = 'refunded' then 'full' else 'none' end,
       settlement_state = case
         when so.payment_state = 'refunded' then 'reversed'
         when so.payment_state = 'held' then 'held_in_escrow'
         when so.payment_state = 'paid' then 'settled'
         else 'unsettled'
       end;

update public.orders o
   set billing_state = case
         when exists (select 1 from public.documents d where d.order_id = o.id and d.doc_type = 'commercial_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')) then 'invoiced'
         when exists (select 1 from public.documents d where d.order_id = o.id and d.doc_type = 'proforma_invoice' and coalesce(d.status, '') not in ('void', 'cancelled')) then 'proforma_issued'
         else 'unbilled'
       end,
       payment_state = case
         when o.status = 'cancelled' and coalesce(o.paid_cents, 0) > 0 then 'refunded'
         when o.paid_cents >= o.total_cents and o.total_cents > 0 then 'paid'
         when o.paid_cents > 0 then 'part_paid'
         else 'unpaid'
       end,
       fulfilment_gate = case when o.paid_cents >= o.total_cents and o.total_cents > 0 then 'unlocked' else 'locked' end,
       settlement_state = case
         when o.paid_cents >= o.total_cents and o.total_cents > 0 then 'settled'
         else 'unsettled'
       end;

-- Trigger ensuring storefront payment NEVER funds Octopus store_orders or unlocks fulfilment gate while unpaid
create or replace function public.trg_guard_store_orders_payment_separation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    -- A merchant store payment status NEVER auto-marks an Octopus order paid or unlocks fulfilment
    if new.payment_state = 'unpaid' then
      new.fulfilment_gate := 'locked';
      new.settlement_state := 'unsettled';
    end if;
  else
    if new.payment_state = 'unpaid' and new.fulfilment_gate = 'unlocked' then
      if not exists (
        select 1 from public.credit_reservations cr
         where cr.target_type = 'dropship_order' and cr.target_id = new.id and cr.status in ('reserved', 'invoiced')
      ) then
        raise exception 'FULFILMENT_LOCKED_UNPAID: storefront payment does not fund Octopus order; fulfilment gate remains locked while unpaid' using errcode = 'P0001';
      end if;
    end if;
    if new.payment_state = 'paid' and old.payment_state <> 'paid' then
      if new.fulfilment_gate = 'locked' then new.fulfilment_gate := 'unlocked'; end if;
      if new.settlement_state in ('unsettled', 'held_in_escrow') then new.settlement_state := 'settled'; end if;
    elsif new.payment_state = 'held' and old.payment_state <> 'held' then
      if new.fulfilment_gate = 'locked' then new.fulfilment_gate := 'unlocked'; end if;
      if new.settlement_state = 'unsettled' then new.settlement_state := 'held_in_escrow'; end if;
    elsif new.payment_state = 'refunded' and old.payment_state <> 'refunded' then
      new.refund_state := 'full';
      new.settlement_state := 'reversed';
    end if;
  end if;
  return new;
end $$;

revoke all on function public.trg_guard_store_orders_payment_separation() from public, anon, authenticated;
grant execute on function public.trg_guard_store_orders_payment_separation() to service_role;

drop trigger if exists trg_guard_store_orders_payment_separation on public.store_orders;
create trigger trg_guard_store_orders_payment_separation
  before insert or update on public.store_orders
  for each row execute function public.trg_guard_store_orders_payment_separation();

-- Sync billing_state & allocation_state when documents / wh_orders change
create or replace function public.trg_sync_order_billing_state()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_so uuid;
begin
  if new.doc_type = 'commercial_invoice' and coalesce(new.status, '') not in ('void', 'cancelled') then
    if new.order_id is not null then
      update public.orders set billing_state = 'invoiced' where id = new.order_id and billing_state <> 'invoiced';
    end if;
    if nullif(new.data ->> 'store_order_id', '') ~ '^[0-9a-f-]{36}$' then
      v_so := (new.data ->> 'store_order_id')::uuid;
      update public.store_orders set billing_state = 'invoiced' where id = v_so and billing_state <> 'invoiced';
    end if;
  elsif new.doc_type = 'proforma_invoice' and coalesce(new.status, '') not in ('void', 'cancelled') then
    if new.order_id is not null then
      update public.orders set billing_state = 'proforma_issued' where id = new.order_id and billing_state = 'unbilled';
    end if;
  end if;
  return new;
end $$;

revoke all on function public.trg_sync_order_billing_state() from public, anon, authenticated;
grant execute on function public.trg_sync_order_billing_state() to service_role;

drop trigger if exists trg_sync_order_billing_state on public.documents;
create trigger trg_sync_order_billing_state
  after insert or update of status on public.documents
  for each row execute function public.trg_sync_order_billing_state();

create or replace function public.trg_sync_wh_allocation_state()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.store_order_id is not null then
    if new.status = 'cancelled' and coalesce(old.status, '') <> 'cancelled' then
      update public.store_orders set allocation_state = 'released' where id = new.store_order_id;
    elsif new.allocated_at is not null and (old.allocated_at is null or tg_op = 'INSERT') then
      update public.store_orders set allocation_state = 'allocated' where id = new.store_order_id;
    end if;
  end if;
  return new;
end $$;

revoke all on function public.trg_sync_wh_allocation_state() from public, anon, authenticated;
grant execute on function public.trg_sync_wh_allocation_state() to service_role;

drop trigger if exists trg_sync_wh_allocation_state on public.wh_orders;
create trigger trg_sync_wh_allocation_state
  after insert or update of allocated_at, status on public.wh_orders
  for each row execute function public.trg_sync_wh_allocation_state();

-- Update ds_order_intake_core (preserves signature & behaviour; records merchant_store_payment_status separately without funding Octopus)
create or replace function public.ds_order_intake_core(p_org uuid, p_channel text, p_order jsonb, p_test boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_channel text := lower(btrim(coalesce(p_channel, '')));
  v_ext text := nullif(btrim(coalesce(p_order ->> 'external_order_id', '')), '');
  v_addr jsonb := p_order -> 'address';
  v_country text;
  v_cur text := upper(coalesce(nullif(btrim(p_order ->> 'currency'), ''), 'USD'));
  v_method text;
  v_incoterm text;
  v_line jsonb;
  v_var public.dropship_variants;
  v_prod public.dropship_products;
  v_lines jsonb := '[]'::jsonb;
  v_other int := greatest(0, coalesce((p_order ->> 'other_items')::int, 0));
  v_qty int;
  v_res jsonb;
  v_so public.store_orders;
  v_risk text := lower(coalesce(nullif(btrim(p_order ->> 'risk'), ''), 'unknown'));
  v_addr_problem text;
  v_hold text;
  v_hold_msg text;
  v_pay jsonb;
  v_existing public.store_orders;
  v_q jsonb;
  v_sq jsonb;
  v_fallback text;
  v_store_pay text := lower(btrim(coalesce(p_order ->> 'store_payment_status', p_order ->> 'financial_status', '')));
begin
  if p_org is null or not exists (select 1 from public.organizations where id = p_org) then raise exception 'NOT_FOUND: Organisation not found.'; end if;
  if v_channel not in ('shopify', 'woocommerce', 'csv', 'manual', 'api', 'wix', 'bigcommerce', 'magento', 'prestashop', 'opencart', 'ebay', 'tiktok_shop', 'amazon', 'walmart', 'etsy') then raise exception 'INVALID_INPUT: Unknown sales channel.'; end if;
  if p_order is null or jsonb_typeof(p_order) <> 'object' or jsonb_typeof(p_order -> 'lines') is distinct from 'array' then
    raise exception 'INVALID_INPUT: The order needs a list of lines.';
  end if;
  if v_ext is null then
    if v_channel = 'manual' then v_ext := 'TEST-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
    else raise exception 'INVALID_INPUT: external_order_id is required.'; end if;
  end if;
  if v_risk not in ('low', 'medium', 'high', 'unknown') then v_risk := 'unknown'; end if;
  if not dropship_feature_on('orders') then
    return jsonb_build_object('ok', false, 'code', 'FEATURE_OFF', 'message', 'Orders are not switched on yet.');
  end if;

  perform pg_advisory_xact_lock(hashtext('ds-intake:' || p_org::text || ':' || v_channel || ':' || v_ext));
  select * into v_existing from public.store_orders where org_id = p_org and channel = v_channel and external_order_id = v_ext limit 1;
  if v_existing.id is not null then
    return jsonb_build_object('ok', true, 'duplicate', true, 'store_order_id', v_existing.id, 'order_number', v_existing.order_number);
  end if;

  if exists (select 1 from public.company_services cs where cs.org_id = p_org and cs.service = 'dropship'
                and (cs.status = 'paused' or (cs.status = 'off' and cs.started_at is not null))) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text, jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', 'DROPSHIP_PAUSED'));
    return jsonb_build_object('ok', false, 'code', 'DROPSHIP_PAUSED', 'message', 'Dropshipping is paused or closed for this company, so new orders are not taken. Fulfil this order in your store.');
  end if;

  if not coalesce(p_test, false)
     and not exists (select 1 from public.organizations o where o.id = p_org and o.kyc_status = 'verified'::public.kyc_status) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text, jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', 'KYC_NOT_VERIFIED'));
    return jsonb_build_object('ok', false, 'code', 'KYC_NOT_VERIFIED', 'message', 'Complete company verification (KYC) first to accept real Dropship orders.');
  end if;

  for v_line in select * from jsonb_array_elements(p_order -> 'lines') loop
    v_qty := greatest(0, coalesce((v_line ->> 'qty')::int, 0));
    if v_qty = 0 then continue; end if;
    v_var := null;
    if nullif(v_line ->> 'variant_id', '') is not null and (v_line ->> 'variant_id') ~ '^[0-9a-fA-F-]{36}$' then
      select * into v_var from public.dropship_variants where id = (v_line ->> 'variant_id')::uuid;
    elsif upper(btrim(coalesce(v_line ->> 'model_no', ''))) ~ '^DS-\d{6}-\d{2}$' then
      select * into v_var from public.dropship_variants where model_no = upper(btrim(v_line ->> 'model_no'));
    end if;
    if v_var.id is not null then
      select * into v_prod from public.dropship_products where id = v_var.product_id;
    end if;
    if v_var.id is null or v_prod.id is null or not public.ds_product_visible(v_prod, p_org) then
      v_other := v_other + v_qty;
      continue;
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('variant_id', v_var.id, 'qty', v_qty,
      'buyer_unit_price_cents', nullif(v_line ->> 'buyer_unit_price_cents', '')::bigint,
      'buyer_paid_cents', nullif(v_line ->> 'buyer_paid_cents', '')::bigint,
      'variant_label', nullif(btrim(coalesce(v_line ->> 'variant_label', '')), ''))));
  end loop;
  if jsonb_array_length(v_lines) = 0 then
    return jsonb_build_object('ok', true, 'ignored', true, 'code', 'NO_OCTOPUS_ITEMS', 'message', 'No Octopus items in this order; nothing to do.', 'other_items', v_other);
  end if;

  v_country := upper(btrim(coalesce(nullif(v_addr ->> 'country', ''), p_order ->> 'country', '')));
  if v_country !~ '^[A-Z]{2}$' then raise exception 'INVALID_INPUT: The delivery country is missing.'; end if;
  v_method := lower(coalesce(nullif(btrim(p_order ->> 'shipping_method'), ''), public.ds_default_method(p_org)));
  if v_method not in ('economy', 'standard', 'express', 'self_ship') then v_method := public.ds_default_method(p_org); end if;
  v_incoterm := public.ds_duty_mode(p_org, v_country);

  if v_method <> 'self_ship' then
    v_q := public.get_dropship_order_quote(v_lines, v_country, v_method, v_incoterm, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, 'order');
    if not coalesce((v_q ->> 'ok')::boolean, false) then
      v_sq := public.get_dropship_order_quote(v_lines, v_country, 'self_ship', v_incoterm, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, 'order');
      if coalesce((v_sq ->> 'ok')::boolean, false) then
        v_method := 'self_ship';
        v_fallback := coalesce(nullif(btrim(v_q ->> 'message'), ''), 'it can''t be priced');
      end if;
    end if;
  end if;

  v_res := public.create_dropship_store_order(
    p_org, v_channel, v_ext, nullif(btrim(coalesce(p_order ->> 'external_order_name', '')), ''),
    coalesce(nullif(btrim(coalesce(p_order ->> 'buyer_name', '')), ''), nullif(btrim(coalesce(v_addr ->> 'name', '')), ''), 'Buyer'),
    coalesce(nullif(btrim(coalesce(p_order ->> 'buyer_phone', '')), ''), nullif(btrim(coalesce(v_addr ->> 'phone', '')), '')),
    coalesce(v_addr, '{}'::jsonb), v_country, v_cur, nullif(p_order ->> 'fx_rate_to_usd', '')::numeric, v_method, v_incoterm, v_lines, coalesce(p_test, false));
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    perform write_audit('ds_order.intake_refused', 'organizations', p_org::text,
      jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'code', v_res ->> 'code'));
    return jsonb_build_object('ok', false, 'code', coalesce(v_res ->> 'code', 'QUOTE_FAILED'), 'message', coalesce(v_res ->> 'message', 'This order could not be priced.'));
  end if;
  if coalesce((v_res ->> 'idempotent')::boolean, false) then
    return jsonb_build_object('ok', true, 'duplicate', true, 'store_order_id', v_res ->> 'store_order_id', 'order_number', v_res ->> 'order_number');
  end if;
  select * into v_so from public.store_orders where id = (v_res ->> 'store_order_id')::uuid;

  -- Record merchant store buyer payment status separately; NEVER sets Octopus payment_state = 'paid'
  if v_store_pay in ('unpaid', 'authorized', 'paid', 'partially_paid', 'refunded', 'voided', 'unknown') then
    update public.store_orders set merchant_store_payment_status = v_store_pay where id = v_so.id;
  end if;

  v_addr_problem := case when lower(coalesce(p_order ->> 'address_check', '')) = 'failed'
                         then coalesce(nullif(btrim(p_order ->> 'address_issue'), ''), 'The store''s address check failed. Check the address with the buyer.')
                         else public.ds_order_address_problem(v_addr, v_country) end;
  insert into public.dropship_order_intake (store_order_id, org_id, channel, other_items_count, risk_level, address_ok, address_issue, payment_due_at, test_order)
  values (v_so.id, p_org, v_channel, v_other, v_risk, v_addr_problem is null, left(v_addr_problem, 300),
          now() + make_interval(days => public.ds_order_expiry_days()), coalesce(p_test, false));
  perform public.ds_order_event(v_so.id, p_org, 'received', 'Order received',
    case when v_other > 0 then format('%s from %s. +%s item%s not from Octopus stay with you.', coalesce(v_so.external_order_name, v_so.order_number), v_channel, v_other, case when v_other = 1 then '' else 's' end)
         else format('%s from %s.', coalesce(v_so.external_order_name, v_so.order_number), v_channel) end,
    v_so.total_cents);

  if v_risk = 'high' then
    v_hold := 'high_risk'; v_hold_msg := 'Your store rated this order high risk. It is not charged and not shipped. Check it in your store, then choose.';
  elsif v_fallback is not null then
    v_hold := 'delivery_choice';
    v_hold_msg := format('Octopus shipping isn''t available for this order (%s). It is set to Self ship: your courier collects from the Octopus warehouse and you pay product and processing only. Pay the order to confirm, or cancel it.', v_fallback);
  elsif v_addr_problem is not null and v_so.fulfilment_mode <> 'buyer_collects' then
    v_hold := 'address'; v_hold_msg := v_addr_problem;
  elsif public.ds_order_stock_short(v_so.id) then
    v_hold := 'stock_shortage'; v_hold_msg := 'Not enough stock for this order right now. It is not charged.';
  end if;
  if v_hold is not null then
    perform public.ds_order_set_hold(v_so.id, v_hold, v_hold_msg);
  else
    v_pay := public.ds_order_try_auto(v_so.id);
  end if;
  select * into v_so from public.store_orders where id = v_so.id;
  perform write_audit('ds_order.received', 'store_orders', v_so.id::text,
    jsonb_build_object('org_id', p_org, 'channel', v_channel, 'external_order_id', v_ext, 'order_number', v_so.order_number,
                       'other_items', v_other, 'hold', v_hold, 'charged', coalesce((v_pay ->> 'ok')::boolean, false), 'test', coalesce(p_test, false)));
  return jsonb_build_object('ok', true, 'duplicate', false, 'store_order_id', v_so.id, 'order_number', v_so.order_number,
    'other_items', v_other, 'hold_code', v_hold, 'total_cents', v_so.total_cents, 'payment_state', v_so.payment_state,
    'merchant_store_payment_status', v_so.merchant_store_payment_status, 'fulfilment_gate', v_so.fulfilment_gate,
    'merchant_status', v_so.merchant_status, 'payment', v_pay);
end $function$;

revoke all on function public.ds_order_intake_core(uuid, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.ds_order_intake_core(uuid, text, jsonb, boolean) to service_role;

-- Unified customer-safe view for separated order statuses
create or replace view public.order_status_breakdown with (security_barrier = true) as
  select
    'store_order'::text as order_kind,
    so.id as order_id,
    so.order_number as order_code,
    so.org_id,
    so.billing_state,
    so.payment_state,
    so.merchant_store_payment_status,
    so.allocation_state,
    so.fulfilment_gate,
    so.refund_state,
    so.settlement_state,
    so.created_at
  from public.store_orders so
  where so.org_id in (select public.my_org_ids())
     or (public.is_staff() and not public.distributor_restricted())
  union all
  select
    'order'::text as order_kind,
    o.id as order_id,
    o.code as order_code,
    o.org_id,
    o.billing_state,
    o.payment_state,
    null::text as merchant_store_payment_status,
    o.allocation_state,
    o.fulfilment_gate,
    o.refund_state,
    o.settlement_state,
    o.created_at
  from public.orders o
  where o.org_id in (select public.my_org_ids())
     or (public.is_staff() and not public.distributor_restricted());

revoke all on public.order_status_breakdown from public, anon;
grant select on public.order_status_breakdown to authenticated, service_role;

-- ── 5. (e) Refund Caps (Completed + Pending) Across All Refund Paths Not Using refund_event ───────────────────

-- 5a. issue_payment_refund: enforce completed + pending (staff_approvals + finance_approvals) against paid_cents / amount_cents
create or replace function public.issue_payment_refund(
  p_org uuid,
  p_invoice_id uuid,
  p_amount_cents bigint,
  p_reason text,
  p_destination text default 'wallet'::text,
  p_idempotency_key text default null::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  inv public.documents;
  v_dest text := coalesce(nullif(lower(btrim(coalesce(p_destination, ''))), ''), 'wallet');
  v_key text := coalesce(nullif(btrim(coalesce(p_idempotency_key, '')), ''), 'cn-refund:' || coalesce(p_invoice_id::text, p_org::text) || ':' || p_amount_cents::text);
  v_existing_j uuid;
  v_cn_id uuid;
  v_cn_no text;
  v_j uuid;
  v_credit_acct uuid;
  v_already_credited bigint;
  v_already_ar_credited bigint;
  v_already_cash_refunded bigint;
  v_pending_cash_refunds bigint := 0;
  v_pending_all_refunds bigint := 0;
  v_cash_paid bigint;
  v_threshold bigint := coalesce((select (value #>> '{}')::bigint from public.site_settings where key = 'payments.approval_threshold_cents'), 100000);
  v_usd bigint;
  v_staff_app_id uuid;
  v_fin_app_id uuid;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  if v_uid is not null then
    perform public.require_step_up();
    if not (is_staff() and (can('finance', 'approve') or can('finance', 'edit') or is_admin())) then
      raise exception 'FORBIDDEN';
    end if;
  end if;
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'REASON_REQUIRED'; end if;
  if v_dest not in ('wallet', 'cash', 'original_method', 'invoice') then
    raise exception 'INVALID_DESTINATION: %', v_dest;
  end if;

  if p_invoice_id is not null then
    perform pg_advisory_xact_lock(hashtext('inv_refund:' || p_invoice_id::text));
  end if;

  select id into v_existing_j from public.journals where idempotency_key = v_key;
  if v_existing_j is not null then
    select id, number into v_cn_id, v_cn_no from public.documents where original_document_id = p_invoice_id and doc_type = 'credit_note' order by created_at desc limit 1;
    return jsonb_build_object('credit_note_id', v_cn_id, 'credit_note_number', v_cn_no, 'journal_id', v_existing_j, 'repeated', true);
  end if;

  select * into inv from public.documents where id = p_invoice_id for update;
  if inv.id is null then raise exception 'DOCUMENT_NOT_FOUND'; end if;
  if inv.org_id <> p_org then raise exception 'ORG_MISMATCH'; end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'INVALID_AMOUNT: refund amount must be positive';
  end if;

  if v_uid is not null then
    v_usd := public.convert_amount(p_amount_cents, inv.currency, 'USD');
    if v_usd > v_threshold then
      select a.id into v_staff_app_id
        from public.staff_approvals a
       where a.kind in ('refund', 'credit_note')
         and a.ref_type = 'document'
         and a.ref_id = inv.id::text
         and a.status = 'approved'
         and a.executed_at is null
         and a.approved_by is not null
         and a.approved_by <> a.requested_by
         and a.amount_minor >= p_amount_cents
       order by a.decided_at desc
       limit 1
       for update;

      if v_staff_app_id is null then
        select f.id into v_fin_app_id
          from public.finance_approvals f
         where f.kind in ('refund', 'credit_note')
           and f.status = 'approved'
           and f.executed_journal_id is null
           and f.approved_by is not null
           and f.approved_by <> f.requested_by
           and f.amount_cents >= p_amount_cents
           and (f.org_id = p_org or (inv.order_id is not null and f.order_id = inv.order_id))
         order by f.decided_at desc
         limit 1
         for update;
      end if;

      if v_staff_app_id is null and v_fin_app_id is null then
        raise exception 'SECOND_APPROVER_REQUIRED: Refunds above % USD require an approved two-person Finance approval', to_char(v_threshold / 100.0, 'FM999,999,990.00');
      end if;
    end if;
  end if;

  -- Pending unexecuted refund/credit approvals targeting this document or its order (excluding the approval currently executing)
  select coalesce(sum(a.amount_minor), 0)::bigint,
         coalesce(sum(a.amount_minor) filter (where coalesce(a.details ->> 'refund_destination', 'wallet') <> 'invoice'), 0)::bigint
    into v_pending_all_refunds, v_pending_cash_refunds
    from public.staff_approvals a
   where a.kind in ('refund', 'credit_note')
     and a.ref_type = 'document'
     and a.ref_id = inv.id::text
     and a.executed_at is null
     and a.status in ('waiting'::public.staff_approval_status, 'approved'::public.staff_approval_status)
     and (v_staff_app_id is null or a.id <> v_staff_app_id);

  if inv.order_id is not null then
    v_pending_all_refunds := v_pending_all_refunds + coalesce((
      select sum(f.amount_cents)::bigint
        from public.finance_approvals f
       where f.kind in ('refund', 'credit_note')
         and f.order_id = inv.order_id
         and f.executed_journal_id is null
         and f.status in ('requested'::public.approval_status, 'approved'::public.approval_status)
         and (v_fin_app_id is null or f.id <> v_fin_app_id)
    ), 0);
    v_pending_cash_refunds := v_pending_cash_refunds + coalesce((
      select sum(f.amount_cents)::bigint
        from public.finance_approvals f
       where f.kind in ('refund', 'credit_note')
         and f.order_id = inv.order_id
         and f.executed_journal_id is null
         and f.status in ('requested'::public.approval_status, 'approved'::public.approval_status)
         and (v_fin_app_id is null or f.id <> v_fin_app_id)
    ), 0);
  end if;

  v_credit_acct := case
    when v_dest = 'wallet' then wallet_account(inv.org_id, inv.currency)
    when v_dest = 'invoice' then receivable_account(inv.org_id, inv.currency)
    else cash_account(inv.currency)
  end;

  if inv.doc_type = 'proforma_invoice' then
    if v_dest = 'invoice' then raise exception 'INVALID_DESTINATION: proforma refunds go to wallet or cash'; end if;
    if exists (select 1 from public.documents where from_proforma_id = inv.id and doc_type = 'commercial_invoice' and coalesce(status, '') not in ('void', 'cancelled')) then
      raise exception 'PROFORMA_ALREADY_INVOICED: refund against the issued commercial_invoice instead';
    end if;
    if p_amount_cents + v_pending_cash_refunds > coalesce(inv.paid_cents, 0) then
      raise exception 'INVALID_AMOUNT: proforma paid % cents, pending % cents, requested refund % cents', coalesce(inv.paid_cents, 0), v_pending_cash_refunds, p_amount_cents;
    end if;

    v_j := post_journal(
      'Deposit refund (pre-invoice) · Proforma ' || inv.number || ' · ' || btrim(p_reason),
      jsonb_build_array(
        jsonb_build_object('account', receivable_account(inv.org_id, inv.currency), 'debit', p_amount_cents, 'credit', 0, 'org', inv.org_id),
        jsonb_build_object('account', v_credit_acct, 'debit', 0, 'credit', p_amount_cents, 'org', case when v_dest = 'wallet' then inv.org_id::text else '' end)
      ),
      v_key, 'refunds', 'document', inv.id
    );
    update public.journals set division_id = inv.division_id where id = v_j;
    update public.ledger_entries set division_id = inv.division_id where journal_id = v_j;

    update public.documents
       set paid_cents = greatest(0, coalesce(paid_cents, 0) - p_amount_cents),
           status = case when greatest(0, coalesce(paid_cents, 0) - p_amount_cents) = 0 then 'awaiting_payment' else 'part_paid' end
     where id = inv.id;

    if v_staff_app_id is not null then
      update public.staff_approvals set executed_at = now(), executed_by = v_uid where id = v_staff_app_id;
    elsif v_fin_app_id is not null then
      update public.finance_approvals set status = 'executed', executed_journal_id = v_j where id = v_fin_app_id;
    end if;

    perform write_audit('payment.deposit_refund_no_invoice', 'documents', inv.id::text,
      jsonb_build_object('proforma', inv.number, 'amount_cents', p_amount_cents, 'destination', v_dest, 'reason', p_reason));
    return jsonb_build_object('credit_note_id', null, 'credit_note_number', null, 'journal_id', v_j, 'repeated', false);
  end if;

  if inv.doc_type <> 'commercial_invoice' then
    raise exception 'INVOICE_REQUIRED: a credit note refund must reference an issued commercial_invoice (or proforma_invoice for pre-invoice deposit reversal)';
  end if;

  select coalesce(sum(amount_cents), 0)::bigint,
         coalesce(sum(amount_cents) filter (where coalesce(data ->> 'refund_destination', 'wallet') = 'invoice'), 0)::bigint
    into v_already_credited, v_already_ar_credited
    from public.documents
   where original_document_id = inv.id and doc_type = 'credit_note' and coalesce(status, '') not in ('void', 'cancelled');

  v_already_cash_refunded := v_already_credited - v_already_ar_credited;
  v_cash_paid := greatest(0::bigint, coalesce(inv.paid_cents, 0) - v_already_ar_credited);

  if v_already_credited + v_pending_all_refunds + p_amount_cents > inv.amount_cents then
    raise exception 'INVALID_AMOUNT: invoice % cents, already credited % cents, pending % cents, requested % cents',
      inv.amount_cents, v_already_credited, v_pending_all_refunds, p_amount_cents;
  end if;

  if v_dest = 'invoice' then
    if p_amount_cents > greatest(0::bigint, inv.amount_cents - coalesce(inv.paid_cents, 0)) then
      raise exception 'INVALID_AMOUNT: unpaid invoice balance % cents, requested AR credit % cents', greatest(0::bigint, inv.amount_cents - coalesce(inv.paid_cents, 0)), p_amount_cents;
    end if;
  else
    if v_already_cash_refunded + v_pending_cash_refunds + p_amount_cents > v_cash_paid then
      raise exception 'INVALID_AMOUNT: invoice paid % cents, already refunded % cents, pending % cents, requested % cents (cannot refund unpaid balance to %)',
        v_cash_paid, v_already_cash_refunded, v_pending_cash_refunds, p_amount_cents, v_dest;
    end if;
  end if;

  select s.subtotal_part, s.vat_part into v_sub, v_vat
    from public.split_vat_inclusive(p_amount_cents, coalesce(inv.subtotal_cents, greatest(0::bigint, coalesce(inv.amount_cents, 0) - coalesce(inv.vat_cents, 0))), coalesce(inv.vat_cents, 0)) s;

  v_cn_no := next_document_number('credit_note', inv.division_id, now(), inv.legal_entity_id);
  insert into public.documents (
    org_id, division_id, legal_entity_id, doc_type, number, order_id,
    subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
    currency, status, original_document_id, data
  )
  values (
    inv.org_id, inv.division_id, inv.legal_entity_id, 'credit_note', v_cn_no, inv.order_id,
    v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label, p_amount_cents,
    inv.currency, 'issued', inv.id,
    jsonb_build_object('reason', btrim(p_reason), 'original_invoice', inv.number, 'refund_destination', v_dest, 'currency', inv.currency)
      || public.uae_vat_json(inv.legal_entity_id, v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label)
  )
  returning id into v_cn_id;

  v_entries := jsonb_build_array(
    jsonb_build_object('account', refunds_account(inv.currency), 'debit', v_sub, 'credit', 0)
  );
  if v_vat > 0 then
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', public.vat_output_account(inv.currency), 'debit', v_vat, 'credit', 0)
    );
  end if;
  v_entries := v_entries || jsonb_build_array(
    jsonb_build_object('account', v_credit_acct, 'debit', 0, 'credit', p_amount_cents, 'org', case when v_dest in ('wallet', 'invoice') then inv.org_id::text else '' end)
  );

  v_j := post_journal('Refund · Credit note ' || v_cn_no || ' (for ' || inv.number || ') · ' || btrim(p_reason), v_entries, v_key, 'refunds', 'document', v_cn_id);
  update public.journals set division_id = inv.division_id where id = v_j;
  update public.ledger_entries set division_id = inv.division_id where journal_id = v_j;

  if v_dest = 'invoice' then
    update public.documents
       set paid_cents = least(amount_cents, coalesce(paid_cents, 0) + p_amount_cents),
           status = case when coalesce(paid_cents, 0) + p_amount_cents >= amount_cents then 'paid' else status end,
           data = coalesce(data, '{}'::jsonb) || jsonb_build_object('credited_by', v_cn_no)
     where id = inv.id;
  end if;

  if v_staff_app_id is not null then
    update public.staff_approvals set executed_at = now(), executed_by = v_uid where id = v_staff_app_id;
  elsif v_fin_app_id is not null then
    update public.finance_approvals set status = 'executed', executed_journal_id = v_j where id = v_fin_app_id;
  end if;

  perform write_audit('payment.refund_credit_note_issued', 'documents', v_cn_id::text,
    jsonb_build_object('credit_note', v_cn_no, 'original_invoice', inv.number, 'subtotal_cents', v_sub, 'vat_cents', v_vat, 'amount_cents', p_amount_cents, 'destination', v_dest, 'reason', p_reason));

  return jsonb_build_object('credit_note_id', v_cn_id, 'credit_note_number', v_cn_no, 'journal_id', v_j, 'repeated', false);
end $function$;

revoke all on function public.issue_payment_refund(uuid, uuid, bigint, text, text, text) from public, anon;
grant execute on function public.issue_payment_refund(uuid, uuid, bigint, text, text, text) to authenticated, service_role;

-- 5b. decide_finance_approval: enforce completed + pending cap on order-linked refunds & credit notes
create or replace function public.decide_finance_approval(p_id uuid, p_approve boolean, p_note text default null)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  a record;
  v_inv record;
  v_ord record;
  v_limit bigint := coalesce((setting('finance_approval_limit_cents'))::text::bigint, 100000);
  v_j uuid;
  v_div uuid;
  v_amt_usd bigint;
  v_sub bigint;
  v_vat bigint := 0;
  v_entries jsonb;
  v_already_credited bigint := 0;
  v_pending_credits bigint := 0;
  v_ord_refunded bigint := 0;
  v_ord_pending bigint := 0;
begin
  perform require_step_up();
  if not can('finance','approve') then raise exception 'FORBIDDEN'; end if;
  select * into a from public.finance_approvals where id = p_id for update;
  if a.id is null then raise exception 'NOT_FOUND'; end if;
  if a.status <> 'requested' then raise exception 'INVALID_TRANSITION'; end if;
  if a.requested_by = auth.uid() then raise exception 'MAKER_CANNOT_APPROVE'; end if;
  v_amt_usd := convert_amount(a.amount_cents, a.currency, 'USD');
  if p_approve and v_amt_usd > v_limit and not is_admin() then raise exception 'OVER_LIMIT_NEEDS_ADMIN'; end if;
  if not p_approve then
    update public.finance_approvals set status = 'rejected', approved_by = auth.uid(), decided_at = now() where id = p_id;
  else
    if a.kind = 'withdrawal' then
      perform public.assert_org_kyc_verified(a.org_id, 'approve a wallet withdrawal');
    end if;
    if a.kind in ('refund','credit_note','adjustment') and a.org_id is not null then
      v_div := coalesce(
        (select o.division_id from public.orders o where o.id = a.order_id),
        (select o2.division_id from public.orders o2 where o2.org_id = a.org_id order by o2.created_at desc limit 1),
        case
          when exists (select 1 from public.company_services cs where cs.org_id = a.org_id and cs.service = 'dropship')
            then public.division_id_of('DS')
          else public.division_id_of('SRC')
        end
      );
      v_sub := a.amount_cents;
      if a.kind = 'credit_note' then
        select id, number, division_id, legal_entity_id, subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents
          into v_inv
          from public.documents
         where order_id = a.order_id and doc_type = 'commercial_invoice' and status <> 'void'
         order by created_at desc limit 1
         for update;
        if v_inv.id is null then raise exception 'CREDIT_NOTE_NEEDS_INVOICE: a credit note must reference an issued invoice of this order'; end if;

        select coalesce(sum(amount_cents), 0)::bigint into v_already_credited
          from public.documents
         where original_document_id = v_inv.id and doc_type = 'credit_note' and coalesce(status, '') not in ('void', 'cancelled');

        select coalesce(sum(f.amount_cents), 0)::bigint into v_pending_credits
          from public.finance_approvals f
         where f.id <> p_id
           and f.order_id = a.order_id
           and f.kind in ('refund', 'credit_note')
           and f.executed_journal_id is null
           and f.status in ('requested'::public.approval_status, 'approved'::public.approval_status);

        if v_already_credited + v_pending_credits + a.amount_cents > coalesce(v_inv.amount_cents, 0) then
          raise exception 'REFUND_EXCEEDS_CAP: invoice % cents, credited % cents, pending % cents, requested % cents',
            v_inv.amount_cents, v_already_credited, v_pending_credits, a.amount_cents;
        end if;
        if coalesce(v_inv.paid_cents, 0) > 0 and (v_already_credited + v_pending_credits + a.amount_cents) > v_inv.paid_cents then
          raise exception 'REFUND_EXCEEDS_CAP: invoice paid % cents, credited % cents, pending % cents, requested % cents',
            v_inv.paid_cents, v_already_credited, v_pending_credits, a.amount_cents;
        end if;

        select s.subtotal_part, s.vat_part into v_sub, v_vat
          from public.split_vat_inclusive(a.amount_cents, coalesce(v_inv.subtotal_cents, greatest(0::bigint, coalesce(v_inv.amount_cents, 0) - coalesce(v_inv.vat_cents, 0))), coalesce(v_inv.vat_cents, 0)) s;
      elsif a.kind = 'refund' and a.order_id is not null then
        select * into v_ord from public.orders where id = a.order_id for update;
        if v_ord.id is not null then
          select coalesce(sum(f.amount_cents), 0)::bigint into v_ord_refunded
            from public.finance_approvals f
           where f.order_id = a.order_id and f.kind in ('refund', 'credit_note') and f.status = 'executed';
          select coalesce(sum(f.amount_cents), 0)::bigint into v_ord_pending
            from public.finance_approvals f
           where f.id <> p_id and f.order_id = a.order_id and f.kind in ('refund', 'credit_note')
             and f.executed_journal_id is null and f.status in ('requested'::public.approval_status, 'approved'::public.approval_status);
          if v_ord_refunded + v_ord_pending + a.amount_cents > coalesce(v_ord.paid_cents, 0) then
            raise exception 'REFUND_EXCEEDS_CAP: order paid % cents, refunded % cents, pending % cents, requested % cents',
              coalesce(v_ord.paid_cents, 0), v_ord_refunded, v_ord_pending, a.amount_cents;
          end if;
        end if;
      end if;

      v_entries := jsonb_build_array(
        jsonb_build_object('account', refunds_account(a.currency), 'debit', v_sub, 'credit', 0)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.vat_output_account(a.currency), 'debit', v_vat, 'credit', 0)
        );
      end if;
      v_entries := v_entries || jsonb_build_array(
        jsonb_build_object('account', wallet_account(a.org_id, a.currency), 'debit', 0, 'credit', a.amount_cents, 'org', a.org_id)
      );

      v_j := post_journal(initcap(replace(a.kind,'_',' ')) || ' · ' || a.reason, v_entries, 'fa:' || p_id, 'refunds', 'finance_approval', p_id);
      if v_div is not null then
        update public.journals set division_id = v_div where id = v_j and division_id is null;
        update public.ledger_entries set division_id = v_div where journal_id = v_j and division_id is null;
      end if;

      if a.kind = 'credit_note' then
        insert into public.documents(
          org_id, legal_entity_id, doc_type, number, order_id,
          subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
          currency, status, data, original_document_id
        )
        values (
          a.org_id, v_inv.legal_entity_id, 'credit_note', next_document_number('credit_note', v_inv.division_id, now(), v_inv.legal_entity_id), a.order_id,
          v_sub, coalesce(v_inv.vat_rate_bp, 0), v_vat, v_inv.vat_label, a.amount_cents,
          a.currency, 'issued',
          jsonb_build_object('reason', a.reason, 'currency', a.currency, 'original_invoice', v_inv.number)
            || public.uae_vat_json(v_inv.legal_entity_id, v_sub, coalesce(v_inv.vat_rate_bp, 0), v_vat, v_inv.vat_label),
          v_inv.id
        );
      end if;
    elsif a.kind = 'payout' then
      insert into public.payouts(supplier_id, amount_cents, currency, status, approval_id) values (a.supplier_id, a.amount_cents, a.currency, 'approved', p_id);
    end if;
    update public.finance_approvals set status = (case when v_j is not null or a.kind = 'payout' then 'executed' else 'approved' end)::approval_status,
      approved_by = auth.uid(), decided_at = now(), executed_journal_id = v_j where id = p_id;
  end if;
  perform write_audit('finance.decide', 'finance_approvals', p_id::text, jsonb_build_object('approve', p_approve, 'note', p_note));
end $function$;

revoke all on function public.decide_finance_approval(uuid, boolean, text) from public, anon;
grant execute on function public.decide_finance_approval(uuid, boolean, text) to authenticated, service_role;

-- 5c. ds10_refund_cap & ds10_refund_execute: enforce completed + pending refunds
create or replace function public.ds10_refund_cap(p_so uuid)
returns bigint
language sql
stable
security definer
set search_path to 'public'
as $function$
  select greatest(0, coalesce(
    x.charged_cents,
    (select e.amount_cents from public.escrow_holds e where e.id = so.escrow_hold_id),
    case when so.kind = 'sample' and so.payment_state = 'paid' then so.total_cents else 0 end,
    0
  ) - coalesce(x.refunded_cents, 0)
    - coalesce((
      select sum(coalesce(dc.refund_cents, dc.suggested_refund_cents, 0))::bigint
        from public.dropship_cases dc
       where dc.store_order_id = so.id
         and dc.status in ('awaiting_approval', 'finance_pending', 'approved', 'refund_pending', 'processing')
         and coalesce(dc.refund_cents, dc.suggested_refund_cents, 0) > 0
         and dc.id::text <> coalesce(nullif(current_setting('octopus.ds10_executing_case_id', true), ''), '')
    ), 0)
    - coalesce((
      select sum(be.pending_refund_minor)::bigint
        from public.billable_events be
       where be.ref_type = 'store_order' and be.ref_id = so.id
    ), 0))::bigint
    from public.store_orders so left join public.dropship_order_intake x on x.store_order_id = so.id
   where so.id = p_so;
$function$;

revoke all on function public.ds10_refund_cap(uuid) from public, anon, authenticated;
grant execute on function public.ds10_refund_cap(uuid) to service_role;

create or replace function public.ds10_refund_execute(p_case uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  c public.dropship_cases;
  so public.store_orders;
  x public.dropship_order_intake;
  h public.escrow_holds;
  inv public.documents;
  v_amt bigint;
  v_cap bigint;
  v_rem bigint;
  v_hold_refund bigint := 0;
  v_excess bigint := 0;
  v_dest text;
  v_j uuid;
  v_cn uuid;
  v_div uuid := division_id_of('DS');
  v_label text;
  v_msg text;
  v_res jsonb;
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  select * into c from public.dropship_cases where id = p_case for update;
  if c.id is null then raise exception 'NOT_FOUND: This case was not found.'; end if;
  if c.status in ('refunded', 'reshipped', 'rejected', 'closed') then raise exception 'CASE_CLOSED: This case is already decided.'; end if;
  v_amt := c.refund_cents;
  if v_amt is null or v_amt <= 0 then raise exception 'INVALID_AMOUNT: Enter the refund amount.'; end if;

  perform pg_advisory_xact_lock(hashtext('so_refund:' || c.store_order_id::text));
  select * into so from public.store_orders where id = c.store_order_id for update;
  select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  if x.store_order_id is null and so.kind = 'sample' and so.payment_state = 'paid' then
    insert into public.dropship_order_intake (store_order_id, org_id, channel, payment_option, charged_cents, charged_at)
    values (so.id, so.org_id, so.channel, 'wallet', so.total_cents, so.created_at)
    on conflict (store_order_id) do nothing;
    select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  end if;

  perform set_config('octopus.ds10_executing_case_id', c.id::text, true);
  v_cap := public.ds10_refund_cap(so.id);
  perform set_config('octopus.ds10_executing_case_id', '', true);
  if v_amt > v_cap then
    raise exception 'REFUND_TOO_HIGH: The refund can be at most %, what was paid for this order and not refunded yet.', ds_order_usd(v_cap);
  end if;
  v_label := case c.kind when 'lost' then 'lost parcel claim' when 'damaged' then 'damaged parcel claim' else 'return' end;

  h := public.ds10_open_hold(so.id);
  if h.id is not null then
    v_rem := h.amount_cents - h.released_cents - h.refunded_cents;
    v_hold_refund := least(v_amt, v_rem);
    v_excess := v_amt - v_hold_refund;
    v_res := public.execute_escrow_action_internal(h.id, 'refund', v_hold_refund, 'Dropship ' || v_label || ' ' || c.code, auth.uid(), 'wallet');
    select id into v_j from public.journals where idempotency_key = 'escrow-ref:' || h.id::text || ':' || (v_res ->> 'refunded_cents');
    v_cn := nullif(v_res ->> 'credit_note_id', '')::uuid;
    if v_excess = 0 then
      v_dest := 'protection';
    else
      select * into x from public.dropship_order_intake where store_order_id = so.id;
    end if;
  else
    v_excess := v_amt;
  end if;

  if v_dest is null then
    select * into inv from public.documents
     where id = coalesce(x.invoice_id, (select e.invoice_id from public.escrow_holds e where e.id = so.escrow_hold_id));
    if inv.id is null and so.kind <> 'sample' then raise exception 'NO_INVOICE: This order has no invoice to credit yet.'; end if;
    v_dest := case when x.payment_option = 'pay_later' and inv.id is not null and coalesce(inv.paid_cents, 0) < inv.amount_cents then 'invoice' else 'wallet' end;
    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(
        v_excess,
        coalesce(inv.subtotal_cents, so.subtotal_cents, greatest(0::bigint, coalesce(inv.amount_cents, so.total_cents, 0) - coalesce(inv.vat_cents, so.vat_cents, 0))),
        coalesce(inv.vat_cents, so.vat_cents, 0)
      ) s;
    v_entries := jsonb_build_array(
      jsonb_build_object('account', refunds_account('USD'), 'debit', v_sub, 'credit', 0)
    );
    if v_vat > 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
    end if;
    v_entries := v_entries || jsonb_build_array(
      case when v_dest = 'wallet'
        then jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_excess, 'org', so.org_id)
        else jsonb_build_object('account', receivable_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_excess, 'org', so.org_id) end
    );
    v_j := post_journal('Dropship ' || v_label || ' ' || c.code || ' · order ' || so.order_number || ' · ' || case when v_dest = 'wallet' then 'refund to wallet' else 'invoice credited' end,
      v_entries, 'ds10-refund:' || c.id::text, 'refunds', 'store_order', so.id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    if inv.id is not null then
      v_cn := public.ds10_credit_note(so.id, inv.id, v_excess, initcap(v_label) || ' ' || c.code, v_dest, c.code);
      if v_dest = 'invoice' then
        update public.documents set paid_cents = least(amount_cents, coalesce(paid_cents, 0) + v_excess),
               status = case when coalesce(paid_cents, 0) + v_excess >= amount_cents then 'paid' else status end,
               data = coalesce(data, '{}'::jsonb) || jsonb_build_object('credited_by', (select number from public.documents where id = v_cn))
         where id = inv.id;
      end if;
    end if;
  end if;

  update public.dropship_order_intake set refunded_cents = refunded_cents + v_amt, updated_at = now() where store_order_id = so.id;
  update public.store_orders
     set refund_state = case when coalesce((select refunded_cents from public.dropship_order_intake where store_order_id = so.id), 0) >= coalesce(so.total_cents, 0) then 'full' else 'partial' end
   where id = so.id;
  update public.dropship_cases
     set status = 'refunded', outcome = 'refund', refund_cents = v_amt, refund_destination = v_dest, refund_journal_id = v_j,
         credit_document_id = coalesce(v_cn, credit_document_id), decided_at = coalesce(decided_at, now()), updated_at = now()
   where id = c.id;
  v_msg := format('%s refunded %s for order %s (%s %s).', ds_order_usd(v_amt),
                  case v_dest when 'invoice' then 'against your invoice' else 'to your wallet' end,
                  coalesce(so.external_order_name, so.order_number), v_label, c.code);
  perform public.ds10_case_step(c.id, 'refunded', v_msg);
  perform public.ds_order_event(so.id, so.org_id, 'refunded', case when v_dest = 'invoice' then 'Invoice credited' else 'Refunded to your wallet' end, v_msg, v_amt);
  perform public.ds10_ticket_reply(c.ticket_id, v_msg || coalesce(' ' || c.outcome_message, ''), true);
  perform public.ds10_notify(so.org_id, 'Refund for order ' || coalesce(so.external_order_name, so.order_number), v_msg, '/account/dropship/orders/' || so.id::text);
  perform write_audit('ds_case.refunded', 'dropship_cases', c.id::text,
    jsonb_build_object('org_id', so.org_id, 'code', c.code, 'amount_cents', v_amt, 'destination', v_dest, 'journal_id', v_j,
                       'credit_note_id', v_cn, 'finance_approval_id', c.finance_approval_id));
  return jsonb_build_object('ok', true, 'code', c.code, 'status', 'refunded', 'refund_cents', v_amt, 'destination', v_dest,
    'credit_note', (select number from public.documents where id = v_cn), 'message', v_msg);
end $function$;

revoke all on function public.ds10_refund_execute(uuid) from public, anon, authenticated;
grant execute on function public.ds10_refund_execute(uuid) to service_role;

-- 5d. ds10_reweigh_dispute_decide: lock + completed + pending refund cap against invoice/reweigh paid amount
create or replace function public.ds10_reweigh_dispute_decide(p_reweigh uuid, p_refund boolean, p_answer text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r public.dropship_reweighs;
  so public.store_orders;
  inv public.documents;
  v_ans text := btrim(coalesce(p_answer, ''));
  v_j uuid;
  v_cn uuid;
  v_div uuid := division_id_of('DS');
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
  v_inv_credited bigint := 0;
  v_rw_refunded bigint := 0;
begin
  if not public.ds10_staff_edit() then raise exception 'FORBIDDEN: Support or Dropship editors decide re-weigh disputes.'; end if;
  if length(v_ans) < 5 or length(v_ans) > 600 then raise exception 'INVALID_INPUT: Write the answer for the merchant (5 to 600 characters).'; end if;
  select * into r from public.dropship_reweighs where id = p_reweigh for update;
  if r.id is null or r.dispute_state is distinct from 'open' then raise exception 'NOT_OPEN: This dispute is not open.'; end if;

  perform pg_advisory_xact_lock(hashtext('rw_refund:' || r.id::text));
  select * into so from public.store_orders where id = r.store_order_id;
  if p_refund then
    if r.amount_cents > public.ds10_approval_limit_cents() then raise exception 'NEEDS_FINANCE: Refunds above US$1,000 go through Finance.'; end if;
    if coalesce(r.refund_cents, 0) > 0 then
      raise exception 'REFUND_EXCEEDS_CAP: reweigh dispute already refunded';
    end if;
    if r.invoice_id is not null then
      select * into inv from public.documents where id = r.invoice_id for update;
      if inv.id is not null then
        select coalesce(sum(amount_cents), 0)::bigint into v_inv_credited
          from public.documents
         where original_document_id = inv.id and doc_type = 'credit_note' and coalesce(status, '') not in ('void', 'cancelled');
        if v_inv_credited + r.amount_cents > coalesce(inv.paid_cents, 0) then
          raise exception 'REFUND_EXCEEDS_CAP: reweigh invoice paid % cents, already credited % cents, requested % cents',
            coalesce(inv.paid_cents, 0), v_inv_credited, r.amount_cents;
        end if;
      end if;
    end if;
    select coalesce(sum(rw2.refund_cents), 0)::bigint into v_rw_refunded
      from public.dropship_reweighs rw2 where rw2.id = r.id and rw2.dispute_state = 'refunded';
    if v_rw_refunded + r.amount_cents > r.amount_cents then
      raise exception 'REFUND_EXCEEDS_CAP: duplicate reweigh refund blocked';
    end if;

    select s.subtotal_part, s.vat_part into v_sub, v_vat
      from public.split_vat_inclusive(r.amount_cents, coalesce(inv.subtotal_cents, greatest(0::bigint, coalesce(inv.amount_cents, 0) - coalesce(inv.vat_cents, 0))), coalesce(inv.vat_cents, 0)) s;
    v_entries := jsonb_build_array(
      jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', v_sub, 'credit', 0)
    );
    if v_vat > 0 then
      v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
    end if;
    v_entries := v_entries || jsonb_build_array(
      jsonb_build_object('account', wallet_account(r.org_id, 'USD'), 'debit', 0, 'credit', r.amount_cents, 'org', r.org_id)
    );
    v_j := post_journal('Dropship re-weigh refund · order ' || so.order_number,
      v_entries, 'ds10-reweigh-refund:' || r.id::text, 'refunds', 'store_order', so.id);
    update public.journals set division_id = v_div where id = v_j;
    update public.ledger_entries set division_id = v_div where journal_id = v_j;
    v_cn := public.ds10_credit_note(so.id, r.invoice_id, r.amount_cents, 'Re-weigh dispute accepted', 'wallet', 'reweigh');
    update public.dropship_reweighs set dispute_state = 'refunded', refund_cents = amount_cents, credit_document_id = v_cn, refund_journal_id = v_j,
           dispute_answer = v_ans, dispute_decided_at = now(), updated_at = now() where id = r.id;
    perform public.ds_order_event(so.id, so.org_id, 'refunded', 'Re-weigh refunded to your wallet', v_ans, r.amount_cents);
  else
    update public.dropship_reweighs set dispute_state = 'rejected', dispute_answer = v_ans, dispute_decided_at = now(), updated_at = now() where id = r.id;
  end if;
  perform public.ds10_notify(r.org_id, 'Re-weigh dispute on order ' || coalesce(so.external_order_name, so.order_number) || ': ' || case when p_refund then 'refunded' else 'not accepted' end,
    v_ans, '/account/dropship/orders/' || so.id::text);
  perform write_audit('ds_reweigh.dispute_' || case when p_refund then 'refunded' else 'rejected' end, 'dropship_reweighs', r.id::text,
    jsonb_build_object('org_id', r.org_id, 'store_order_id', so.id, 'journal_id', v_j, 'credit_note_id', v_cn));
  return jsonb_build_object('ok', true, 'state', case when p_refund then 'refunded' else 'rejected' end,
    'credit_note', (select number from public.documents where id = v_cn));
end $function$;

revoke all on function public.ds10_reweigh_dispute_decide(uuid, boolean, text) from public, anon;
grant execute on function public.ds10_reweigh_dispute_decide(uuid, boolean, text) to authenticated, service_role;

-- 5e. ds_order_cancel_core: cap cancellation refund at paid - (completed + pending)
create or replace function public.ds_order_cancel_core(p_so uuid, p_reason text, p_source text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  so public.store_orders;
  x public.dropship_order_intake;
  w public.wh_orders;
  l public.wh_order_lines;
  h public.escrow_holds;
  inv public.documents;
  v_reason text := left(coalesce(nullif(btrim(coalesce(p_reason, '')), ''), case when p_source = 'store' then 'Cancelled in the store' else 'Cancelled by the merchant' end), 300);
  v_refund bigint := 0;
  v_cap bigint := 0;
  v_cn_id uuid;
  v_cn_no text;
  v_j uuid;
  v_claims text;
  v_msg text;
  v_div uuid := division_id_of('DS');
  v_sub bigint;
  v_vat bigint;
  v_entries jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('so_refund:' || p_so::text));
  select * into so from public.store_orders where id = p_so for update;
  if so.id is null then raise exception 'NOT_FOUND: This order was not found.'; end if;
  if so.cancelled_at is not null then
    return jsonb_build_object('ok', true, 'accepted', true, 'already', true, 'store_order_id', so.id, 'order_number', so.order_number);
  end if;
  select * into x from public.dropship_order_intake where store_order_id = so.id for update;
  if x.store_order_id is null then
    insert into public.dropship_order_intake (store_order_id, org_id, channel) values (so.id, so.org_id, so.channel) returning * into x;
  end if;

  if public.ds_order_packing_started(so.id) then
    v_msg := 'Packing has started, so this order can''t be cancelled. After delivery you can ask for a return from Support.';
    update public.dropship_order_intake set cancel_state = 'rejected', cancel_message = v_msg, updated_at = now() where store_order_id = so.id;
    perform public.ds_order_event(so.id, so.org_id, 'cancel_rejected', 'Cancellation refused', v_msg);
    if p_source = 'store' then perform public.ds_order_channel_task(so.id, so.org_id, so.channel, 'reject_cancellation', jsonb_build_object('reason', v_msg)); end if;
    perform write_audit('ds_order.cancel_rejected', 'store_orders', so.id::text, jsonb_build_object('org_id', so.org_id, 'source', p_source, 'reason', v_reason));
    return jsonb_build_object('ok', true, 'accepted', false, 'store_order_id', so.id, 'order_number', so.order_number, 'message', v_msg);
  end if;

  select * into w from public.wh_orders where store_order_id = so.id and status <> 'cancelled' for update;
  if w.id is not null then
    v_claims := coalesce(current_setting('request.jwt.claims', true), '');
    perform set_config('request.jwt.claims', '', true);
    begin
      if w.allocated_at is not null then
        for l in select * from public.wh_order_lines where order_id = w.id order by item_id loop
          perform public.wh_post_order_movement(w.id, l.item_id, 'release', l.qty, format('Order %s cancelled: %s', w.code, v_reason), w.warehouse_code);
        end loop;
      end if;
      update public.wh_orders set status = 'cancelled', cancel_reason = left(v_reason, 500), cancelled_at = now(), updated_at = now() where id = w.id;
    exception when others then
      perform set_config('request.jwt.claims', v_claims, true);
      raise;
    end;
    perform set_config('request.jwt.claims', v_claims, true);
    perform write_audit('wh_order.cancelled', 'wh_orders', w.id::text, jsonb_build_object('code', w.code, 'from', w.status, 'reason', v_reason, 'by', 'dropship_cancel'));
  end if;

  if so.payment_state = 'held' or (x.payment_option = 'protection' and so.escrow_hold_id is not null) then
    select * into h from public.escrow_holds where id = so.escrow_hold_id;
    if h.id is not null and h.amount_cents - h.released_cents - h.refunded_cents > 0 then
      v_refund := h.amount_cents - h.released_cents - h.refunded_cents;
      perform public.execute_escrow_action_internal(h.id, 'refund', v_refund, 'Cancelled before packing: ' || v_reason, auth.uid(), 'wallet');
    end if;
  elsif so.payment_state = 'paid' and x.charged_cents is not null and x.payment_option in ('wallet', 'aggregator', 'pay_later') then
    v_cap := public.ds10_refund_cap(so.id);
    v_refund := least(x.charged_cents, v_cap);
    if v_refund > 0 then
      select * into inv from public.documents where id = x.invoice_id;
      select s.subtotal_part, s.vat_part into v_sub, v_vat
        from public.split_vat_inclusive(
          v_refund,
          coalesce(inv.subtotal_cents, so.subtotal_cents, greatest(0::bigint, v_refund - coalesce(inv.vat_cents, so.vat_cents, 0))),
          coalesce(inv.vat_cents, so.vat_cents, 0)
        ) s;
      v_entries := jsonb_build_array(
        jsonb_build_object('account', revenue_account('dropship', 'USD'), 'debit', v_sub, 'credit', 0)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
      end if;
      v_entries := v_entries || jsonb_build_array(
        case when x.payment_option in ('wallet', 'aggregator')
          then jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_refund, 'org', so.org_id)
          else jsonb_build_object('account', receivable_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_refund, 'org', so.org_id) end
      );
      v_j := post_journal('Dropship order ' || so.order_number || ' cancelled before packing · ' || case when x.payment_option in ('wallet', 'aggregator') then 'refund to wallet' else 'invoice credited' end,
        v_entries, 'ds-refund:' || so.id::text, case when x.payment_option in ('wallet', 'aggregator') then 'refunds' else 'dropship' end, 'store_order', so.id);
      update public.journals set division_id = v_div where id = v_j;
      update public.ledger_entries set division_id = v_div where journal_id = v_j;
      if inv.id is not null then
        v_cn_no := next_document_number('credit_note', v_div, now(), inv.legal_entity_id);
        insert into public.documents (
          org_id, division_id, legal_entity_id, doc_type, number,
          subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
          currency, status, original_document_id, data
        )
        values (
          so.org_id, v_div, inv.legal_entity_id, 'credit_note', v_cn_no,
          v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label, v_refund,
          'USD', 'issued', inv.id,
          jsonb_build_object('service', 'dropship', 'store_order_id', so.id, 'order_number', so.order_number, 'reason', v_reason,
                             'refund_destination', case when x.payment_option in ('wallet', 'aggregator') then 'wallet' else 'invoice' end)
            || public.uae_vat_json(inv.legal_entity_id, v_sub, coalesce(inv.vat_rate_bp, 0), v_vat, inv.vat_label)
        )
        returning id into v_cn_id;
        if x.payment_option = 'pay_later' then
          update public.documents set paid_cents = amount_cents, status = 'paid',
                 data = coalesce(data, '{}'::jsonb) || jsonb_build_object('credited_by', v_cn_no, 'settled_by', 'credit_note') where id = inv.id;
        end if;
      end if;
      update public.store_orders set payment_state = 'refunded', updated_at = now() where id = so.id;
    end if;
  elsif so.payment_state = 'paid' and so.kind = 'sample' and coalesce(so.total_cents, 0) > 0 then
    v_cap := public.ds10_refund_cap(so.id);
    v_refund := least(so.total_cents, v_cap);
    if v_refund > 0 then
      select s.subtotal_part, s.vat_part into v_sub, v_vat
        from public.split_vat_inclusive(v_refund, coalesce(so.subtotal_cents, greatest(0::bigint, v_refund - coalesce(so.vat_cents, 0))), coalesce(so.vat_cents, 0)) s;
      v_entries := jsonb_build_array(
        jsonb_build_object('account', revenue_account('dropship_samples', 'USD'), 'debit', v_sub, 'credit', 0),
        jsonb_build_object('account', wallet_account(so.org_id, 'USD'), 'debit', 0, 'credit', v_refund, 'org', so.org_id)
      );
      if v_vat > 0 then
        v_entries := v_entries || jsonb_build_array(jsonb_build_object('account', public.vat_output_account('USD'), 'debit', v_vat, 'credit', 0));
      end if;
      v_j := post_journal('Dropship sample order ' || so.order_number || ' cancelled before packing · refund to wallet',
        v_entries, 'ds-refund:' || so.id::text, 'refunds', 'store_order', so.id);
      update public.journals set division_id = v_div where id = v_j;
      update public.ledger_entries set division_id = v_div where journal_id = v_j;
      update public.store_orders set payment_state = 'refunded', updated_at = now() where id = so.id;
    end if;
  end if;

  perform public.cancel_store_order(so.id, v_reason);
  v_msg := case when v_refund > 0 and x.payment_option = 'pay_later' then format('Order %s cancelled. Invoice credited with %s.', coalesce(so.external_order_name, so.order_number), public.ds_order_usd(v_refund))
                when v_refund > 0 then format('Order %s cancelled. %s returned to your wallet.', coalesce(so.external_order_name, so.order_number), public.ds_order_usd(v_refund))
                else format('Order %s cancelled. Nothing was charged.', coalesce(so.external_order_name, so.order_number)) end;
  update public.dropship_order_intake
     set cancel_state = 'accepted', cancel_message = v_msg, refunded_cents = refunded_cents + v_refund, credit_document_id = coalesce(v_cn_id, credit_document_id), updated_at = now()
   where store_order_id = so.id;
  perform public.ds_order_event(so.id, so.org_id, 'cancel_accepted', 'Cancelled', v_msg, nullif(v_refund, 0));
  if v_refund > 0 then perform public.ds_order_event(so.id, so.org_id, 'refunded', case when x.payment_option = 'pay_later' then 'Invoice credited' else 'Refunded to your wallet' end, v_msg, v_refund); end if;
  perform public.ds_order_channel_task(so.id, so.org_id, so.channel, case when p_source = 'store' then 'accept_cancellation' else 'release_fulfillment' end, jsonb_build_object('reason', v_reason));
  perform write_audit('ds_order.cancelled', 'store_orders', so.id::text,
    jsonb_build_object('org_id', so.org_id, 'source', p_source, 'reason', v_reason, 'refund_cents', v_refund, 'credit_note', v_cn_no, 'journal_id', v_j));
  return jsonb_build_object('ok', true, 'accepted', true, 'store_order_id', so.id, 'order_number', so.order_number, 'refund_cents', v_refund, 'credit_note', v_cn_no, 'message', v_msg);
end $function$;

revoke all on function public.ds_order_cancel_core(uuid, text, text) from public, anon, authenticated;
grant execute on function public.ds_order_cancel_core(uuid, text, text) to service_role;

-- 5f. Escrow holds: enforce completed + pending approvals cap
create or replace function public.finance_act_on_escrow_hold(
  p_hold_id uuid,
  p_action text,
  p_amount_cents bigint default null::bigint,
  p_reason text default 'Milestone confirmed'::text,
  p_refund_destination text default 'wallet'::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  h escrow_holds;
  v_amt bigint;
  v_pending bigint := 0;
  v_rem bigint;
  v_threshold bigint := coalesce((select (value #>> '{}')::bigint from site_settings where key = 'payments.approval_threshold_cents'), 100000);
  v_app_id uuid;
begin
  if v_uid is null or not (is_staff() and (can('finance', 'approve') or can('finance', 'edit') or is_admin())) then
    raise exception 'FORBIDDEN';
  end if;
  perform pg_advisory_xact_lock(hashtext('escrow_hold:' || p_hold_id::text));
  select * into h from escrow_holds where id = p_hold_id for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  if not in_division(h.division_id) then raise exception 'FORBIDDEN_DIVISION'; end if;
  if p_action not in ('release', 'partial_release', 'refund') then
    raise exception 'INVALID_ACTION';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'REASON_REQUIRED';
  end if;

  select coalesce(sum(ea.amount_cents), 0)::bigint into v_pending
    from public.escrow_hold_approvals ea
   where ea.hold_id = p_hold_id and ea.status = 'pending';

  v_rem := greatest(0::bigint, h.amount_cents - h.released_cents - h.refunded_cents - v_pending);
  v_amt := coalesce(p_amount_cents, v_rem);
  if v_amt <= 0 or v_amt > v_rem then
    raise exception 'INVALID_AMOUNT';
  end if;

  if convert_amount(v_amt, h.currency, 'USD') > v_threshold then
    insert into escrow_hold_approvals (
      hold_id, action, amount_cents, refund_destination, reason, status, proposed_by
    )
    values (
      p_hold_id, p_action, v_amt, case when p_action = 'refund' then coalesce(p_refund_destination, 'wallet') else null end,
      btrim(p_reason), 'pending', v_uid
    )
    returning id into v_app_id;

    insert into escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
    values (p_hold_id, h.org_id, 'approval_requested', 'Two-person Finance approval requested (' || replace(p_action, '_', ' ') || ')', btrim(p_reason), v_amt, v_uid);

    perform write_audit(
      'payment_protection.approval_proposed',
      'escrow_hold_approvals',
      v_app_id::text,
      jsonb_build_object('hold_id', p_hold_id, 'action', p_action, 'amount_cents', v_amt, 'reason', p_reason)
    );
    return jsonb_build_object('requires_second_approver', true, 'approval_id', v_app_id, 'hold_id', p_hold_id);
  end if;

  return execute_escrow_action_internal(p_hold_id, p_action, v_amt, btrim(p_reason), v_uid, p_refund_destination)
         || jsonb_build_object('requires_second_approver', false);
end $function$;

revoke all on function public.finance_act_on_escrow_hold(uuid, text, bigint, text, text) from public, anon;
grant execute on function public.finance_act_on_escrow_hold(uuid, text, bigint, text, text) to authenticated, service_role;

create or replace function public.decide_escrow_hold_approval(p_approval_id uuid, p_approve boolean, p_note text default null::text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  a escrow_hold_approvals;
  v_res jsonb;
begin
  if v_uid is null or not (is_staff() and (can('finance', 'approve') or is_admin())) then
    raise exception 'FORBIDDEN';
  end if;
  select * into a from escrow_hold_approvals where id = p_approval_id for update;
  if a.id is null then raise exception 'NOT_FOUND'; end if;
  if a.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  if a.proposed_by = v_uid then
    raise exception 'MAKER_CANNOT_APPROVE: releases and refunds above the threshold require a second Finance approver';
  end if;

  if not p_approve then
    update escrow_hold_approvals
       set status = 'rejected', approved_by = v_uid, decision_note = p_note, decided_at = now()
     where id = p_approval_id;
    perform write_audit('payment_protection.approval_rejected', 'escrow_hold_approvals', p_approval_id::text, jsonb_build_object('hold_id', a.hold_id, 'note', p_note));
    return jsonb_build_object('approval_id', p_approval_id, 'status', 'rejected');
  end if;

  update escrow_hold_approvals
     set status = 'approved', approved_by = v_uid, decision_note = p_note, decided_at = now()
   where id = p_approval_id;

  perform set_config('octopus.executing_escrow_approval_id', p_approval_id::text, true);
  v_res := execute_escrow_action_internal(a.hold_id, a.action, a.amount_cents, a.reason, v_uid, coalesce(a.refund_destination, 'wallet'));
  perform set_config('octopus.executing_escrow_approval_id', '', true);
  perform write_audit('payment_protection.approval_approved', 'escrow_hold_approvals', p_approval_id::text, jsonb_build_object('hold_id', a.hold_id, 'note', p_note));
  return v_res || jsonb_build_object('approval_id', p_approval_id, 'approval_status', 'approved');
end $function$;

revoke all on function public.decide_escrow_hold_approval(uuid, boolean, text) from public, anon;
grant execute on function public.decide_escrow_hold_approval(uuid, boolean, text) to authenticated, service_role;

create or replace function public.execute_escrow_action_internal(
  p_hold_id uuid,
  p_action text,
  p_amount_cents bigint,
  p_reason text,
  p_actor uuid,
  p_refund_destination text default 'wallet'::text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  h public.escrow_holds;
  v_ord public.orders;
  v_rem bigint;
  v_pending bigint := 0;
  v_new_rel bigint;
  v_new_ref bigint;
  v_status text;
  v_inv_id uuid;
  v_inv_no text;
  v_cn_id uuid;
  v_cn_no text;
  v_stream text;
  v_j uuid;
  v_rev_j uuid;
  v_dest_acct uuid;
  v_ar_journal_id uuid;
  v_ar_rev_acct uuid;
  v_sub bigint;
  v_vat bigint := 0;
  v_vat_rate_bp int := 0;
  v_vat_label text := null;
  v_rel_sub bigint;
  v_rel_vat bigint;
  v_inv_amt bigint;
  v_inv_sub bigint;
  v_inv_vat bigint;
  v_inv_paid bigint;
  v_ord_new_paid bigint;
  v_inv_doc public.documents;
  v_cn_sub bigint;
  v_cn_vat bigint;
  v_entries jsonb;
  v_exec_app text := nullif(current_setting('octopus.executing_escrow_approval_id', true), '');
begin
  perform pg_advisory_xact_lock(hashtext('escrow_hold:' || p_hold_id::text));
  select * into h from public.escrow_holds where id = p_hold_id for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;

  select coalesce(sum(ea.amount_cents), 0)::bigint into v_pending
    from public.escrow_hold_approvals ea
   where ea.hold_id = p_hold_id
     and ea.status = 'pending'
     and (v_exec_app is null or ea.id::text <> v_exec_app);

  v_rem := greatest(0::bigint, h.amount_cents - h.released_cents - h.refunded_cents - v_pending);
  if p_amount_cents <= 0 or p_amount_cents > v_rem then
    raise exception 'INVALID_AMOUNT: remaining available % cents (pending %), requested % cents', v_rem, v_pending, p_amount_cents;
  end if;

  v_stream := case h.service when 'sourcing' then 'orders' when 'advertising' then 'ads' when 'saas' then 'service_fees' else h.service end;

  v_sub := h.amount_cents;
  if h.store_order_id is not null then
    select coalesce(so.subtotal_cents, greatest(0::bigint, so.total_cents - coalesce(so.vat_cents, 0))), coalesce(so.vat_cents, 0), coalesce(so.vat_rate_bp, 0), so.vat_label
      into v_sub, v_vat, v_vat_rate_bp, v_vat_label
      from public.store_orders so where so.id = h.store_order_id;
  elsif h.order_id is not null then
    select * into v_ord from public.orders where id = h.order_id for update;
    select coalesce(v_ord.subtotal_cents, greatest(0::bigint, v_ord.total_cents - coalesce(v_ord.vat_cents, 0))), coalesce(v_ord.vat_cents, 0), coalesce(v_ord.vat_rate_bp, 0), v_ord.vat_label
      into v_sub, v_vat, v_vat_rate_bp, v_vat_label;
  elsif h.document_id is not null then
    select coalesce(d.subtotal_cents, greatest(0::bigint, coalesce(d.amount_cents, 0) - coalesce(d.vat_cents, 0))), coalesce(d.vat_cents, 0), coalesce(d.vat_rate_bp, 0), d.vat_label
      into v_sub, v_vat, v_vat_rate_bp, v_vat_label
      from public.documents d where d.id = h.document_id;
  end if;

  select j.id into v_ar_journal_id
    from public.journals j
   where (h.order_id is not null and (
            j.idempotency_key in ('pi:' || h.order_id::text, 'paylater-ar:' || h.order_id::text)
            or (j.ref_type = 'order' and j.ref_id = h.order_id and coalesce(j.idempotency_key, '') ~ '^(pi|poolpi|paylater-ar):')
         ))
      or (h.document_id is not null and j.idempotency_key = 'doc-ar:' || h.document_id::text)
   order by j.created_at asc
   limit 1;

  if p_action in ('release', 'partial_release') then
    v_new_rel := h.released_cents + p_amount_cents;
    v_new_ref := h.refunded_cents;
    v_status := case when v_new_rel + v_new_ref >= h.amount_cents then 'released' else 'partially_released' end;
    if h.order_id is not null then
      v_ord_new_paid := least(v_ord.total_cents, coalesce(v_ord.paid_cents, 0) + p_amount_cents);
    end if;

    v_inv_id := h.invoice_id;
    if v_inv_id is null and h.order_id is not null then
      select id into v_inv_id from public.documents where order_id = h.order_id and doc_type = 'commercial_invoice' and coalesce(status, '') not in ('void', 'cancelled') limit 1;
    end if;

    if v_inv_id is not null then
      update public.documents
         set paid_cents = least(amount_cents, greatest(coalesce(paid_cents, 0) + p_amount_cents, case when h.order_id is not null then v_ord_new_paid else 0 end)),
             status = case when least(amount_cents, greatest(coalesce(paid_cents, 0) + p_amount_cents, case when h.order_id is not null then v_ord_new_paid else 0 end)) >= coalesce(amount_cents, 0) then 'paid' else 'part_paid' end
       where id = v_inv_id;
    elsif v_status = 'released' and v_new_rel > 0 and (h.order_id is null or v_ord_new_paid >= v_ord.total_cents) then
      v_inv_amt := case when h.order_id is not null then v_ord.total_cents else v_new_rel end;
      v_inv_paid := case when h.order_id is not null then v_ord_new_paid else v_new_rel end;
      select s.subtotal_part, s.vat_part into v_inv_sub, v_inv_vat from public.split_vat_inclusive(v_inv_amt, v_sub, v_vat) s;

      v_inv_no := next_document_number('invoice', h.division_id, now(), h.legal_entity_id);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number, order_id,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents,
        currency, status, payment_option, from_proforma_id, data
      )
      values (
        h.org_id, h.division_id, h.legal_entity_id, 'commercial_invoice', v_inv_no, h.order_id,
        v_inv_sub, v_vat_rate_bp, v_inv_vat, v_vat_label, v_inv_amt, v_inv_paid,
        h.currency, case when v_inv_paid >= v_inv_amt then 'paid' else 'part_paid' end,
        'payment_protection', h.document_id,
        jsonb_build_object('service', h.service, 'hold_id', h.id, 'payment_option', 'payment_protection', 'released_cents', v_new_rel)
          || case when h.store_order_id is not null then jsonb_build_object('store_order_id', h.store_order_id) else '{}'::jsonb end
          || public.uae_vat_json(h.legal_entity_id, v_inv_sub, v_vat_rate_bp, v_inv_vat, v_vat_label)
      )
      returning id into v_inv_id;
    end if;

    if h.store_order_id is not null or v_ar_journal_id is not null then
      v_dest_acct := receivable_account(h.org_id, h.currency);
      v_entries := jsonb_build_array(
        jsonb_build_object('account', protection_hold_account(h.org_id, h.currency), 'debit', p_amount_cents, 'credit', 0, 'org', h.org_id),
        jsonb_build_object('account', v_dest_acct, 'debit', 0, 'credit', p_amount_cents, 'org', h.org_id::text)
      );
    else
      select s.subtotal_part, s.vat_part into v_rel_sub, v_rel_vat from public.split_vat_inclusive(p_amount_cents, v_sub, v_vat) s;
      v_entries := jsonb_build_array(
        jsonb_build_object('account', protection_hold_account(h.org_id, h.currency), 'debit', p_amount_cents, 'credit', 0, 'org', h.org_id),
        jsonb_build_object('account', revenue_account(v_stream, h.currency), 'debit', 0, 'credit', v_rel_sub)
      );
      if v_rel_vat > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.vat_output_account(h.currency), 'debit', 0, 'credit', v_rel_vat)
        );
      end if;
    end if;

    v_j := post_journal(
      'Payment protection released · ' || coalesce(v_inv_no, h.id::text) || ' · ' || p_reason,
      v_entries,
      'escrow-rel:' || h.id::text || ':' || v_new_rel::text, v_stream, 'wallet_hold', h.id
    );
    update public.journals set division_id = h.division_id where id = v_j;
    update public.ledger_entries set division_id = h.division_id where journal_id = v_j;

    update public.escrow_holds
       set released_cents = v_new_rel, status = v_status, invoice_id = v_inv_id,
           dispute_resolution = case when h.status = 'disputed' then p_reason else dispute_resolution end,
           dispute_resolved_by = case when h.status = 'disputed' then p_actor else dispute_resolved_by end,
           dispute_resolved_at = case when h.status = 'disputed' then now() else dispute_resolved_at end,
           updated_at = now()
     where id = p_hold_id;

    if h.order_id is not null then
      update public.orders
         set paid_cents = v_ord_new_paid,
             status = case when status = 'balance_pending' and v_ord_new_paid >= total_cents then 'balance_paid'::order_status else status end
       where id = h.order_id;
    elsif v_status = 'released' and h.store_order_id is not null then
      update public.store_orders set payment_state = 'paid', updated_at = now() where id = h.store_order_id and payment_state = 'held';
    end if;

    insert into public.escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
    values
      (p_hold_id, h.org_id, 'milestone_reached', 'Milestone reached', p_reason, p_amount_cents, p_actor),
      (p_hold_id, h.org_id, 'released', case when v_status = 'released' then 'Released in full' else 'Partly released' end, p_reason, p_amount_cents, p_actor);

    perform write_audit('payment_protection.released', 'escrow_holds', p_hold_id::text,
      jsonb_build_object('amount_cents', p_amount_cents, 'status', v_status, 'invoice_id', v_inv_id, 'store_order_id', h.store_order_id, 'reason', p_reason));
    return jsonb_build_object('hold_id', p_hold_id, 'status', v_status, 'released_cents', v_new_rel, 'invoice_id', v_inv_id);
  else
    v_new_rel := h.released_cents;
    v_new_ref := h.refunded_cents + p_amount_cents;
    v_status := case when v_new_rel + v_new_ref >= h.amount_cents then 'refunded' else h.status end;
    if v_status = 'disputed' and v_new_rel + v_new_ref < h.amount_cents then
      v_status := case when v_new_rel > 0 then 'partially_released' else 'held' end;
    end if;

    v_dest_acct := case when coalesce(p_refund_destination, 'wallet') = 'wallet' then wallet_account(h.org_id, h.currency) else cash_account(h.currency) end;
    v_j := post_journal(
      'Payment protection refund · ' || h.id::text || ' · ' || p_reason,
      jsonb_build_array(
        jsonb_build_object('account', protection_hold_account(h.org_id, h.currency), 'debit', p_amount_cents, 'credit', 0, 'org', h.org_id),
        jsonb_build_object('account', v_dest_acct, 'debit', 0, 'credit', p_amount_cents, 'org', case when coalesce(p_refund_destination, 'wallet') = 'wallet' then h.org_id::text else '' end)
      ),
      'escrow-ref:' || h.id::text || ':' || v_new_ref::text, 'refunds', 'wallet_hold', h.id
    );
    update public.journals set division_id = h.division_id where id = v_j;
    update public.ledger_entries set division_id = h.division_id where journal_id = v_j;

    if v_ar_journal_id is not null then
      select s.subtotal_part, s.vat_part into v_cn_sub, v_cn_vat from public.split_vat_inclusive(p_amount_cents, v_sub, v_vat) s;
      select la.id into v_ar_rev_acct
        from public.ledger_entries le
        join public.ledger_accounts la on la.id = le.account_id
       where le.journal_id = v_ar_journal_id and la.kind = 'revenue' and le.credit_cents > 0
       limit 1;
      v_ar_rev_acct := coalesce(v_ar_rev_acct, revenue_account(case when h.order_id is not null then 'orders' else v_stream end, h.currency));
      v_entries := jsonb_build_array(
        jsonb_build_object('account', v_ar_rev_acct, 'debit', v_cn_sub, 'credit', 0),
        jsonb_build_object('account', receivable_account(h.org_id, h.currency), 'debit', 0, 'credit', p_amount_cents, 'org', h.org_id::text)
      );
      if v_cn_vat > 0 then
        v_entries := v_entries || jsonb_build_array(
          jsonb_build_object('account', public.vat_output_account(h.currency), 'debit', v_cn_vat, 'credit', 0)
        );
      end if;
      v_rev_j := post_journal(
        'Payment protection refund AR/revenue reversal · ' || h.id::text || ' · ' || p_reason,
        v_entries,
        'escrow-pi-rev:' || h.id::text || ':' || v_new_ref::text, case when h.order_id is not null then 'orders' else v_stream end, 'wallet_hold', h.id
      );
      update public.journals set division_id = h.division_id where id = v_rev_j;
      update public.ledger_entries set division_id = h.division_id where journal_id = v_rev_j;
    end if;

    v_inv_id := h.invoice_id;
    if v_inv_id is not null then
      select * into v_inv_doc from public.documents where id = v_inv_id;
      select s.subtotal_part, s.vat_part into v_cn_sub, v_cn_vat
        from public.split_vat_inclusive(p_amount_cents, coalesce(v_inv_doc.subtotal_cents, greatest(0::bigint, coalesce(v_inv_doc.amount_cents, 0) - coalesce(v_inv_doc.vat_cents, 0))), coalesce(v_inv_doc.vat_cents, 0)) s;
      v_cn_no := next_document_number('credit_note', h.division_id, now(), h.legal_entity_id);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number, order_id,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents,
        currency, status, original_document_id, data
      )
      values (
        h.org_id, h.division_id, h.legal_entity_id, 'credit_note', v_cn_no, h.order_id,
        v_cn_sub, coalesce(v_inv_doc.vat_rate_bp, 0), v_cn_vat, v_inv_doc.vat_label, p_amount_cents,
        h.currency, 'issued', v_inv_id,
        jsonb_build_object('reason', p_reason, 'hold_id', h.id, 'refund_destination', coalesce(p_refund_destination, 'wallet'))
          || case when h.store_order_id is not null then jsonb_build_object('store_order_id', h.store_order_id) else '{}'::jsonb end
          || public.uae_vat_json(h.legal_entity_id, v_cn_sub, coalesce(v_inv_doc.vat_rate_bp, 0), v_cn_vat, v_inv_doc.vat_label)
      )
      returning id into v_cn_id;
    elsif v_new_rel > 0 and v_new_rel + v_new_ref >= h.amount_cents and h.order_id is null then
      select s.subtotal_part, s.vat_part into v_inv_sub, v_inv_vat from public.split_vat_inclusive(v_new_rel, v_sub, v_vat) s;
      v_inv_no := next_document_number('invoice', h.division_id, now(), h.legal_entity_id);
      insert into public.documents (
        org_id, division_id, legal_entity_id, doc_type, number, order_id,
        subtotal_cents, vat_rate_bp, vat_cents, vat_label, amount_cents, paid_cents,
        currency, status, payment_option, from_proforma_id, data
      )
      values (
        h.org_id, h.division_id, h.legal_entity_id, 'commercial_invoice', v_inv_no, null,
        v_inv_sub, v_vat_rate_bp, v_inv_vat, v_vat_label, v_new_rel, v_new_rel,
        h.currency, 'paid', 'payment_protection', h.document_id,
        jsonb_build_object('service', h.service, 'hold_id', h.id, 'payment_option', 'payment_protection', 'released_cents', v_new_rel)
          || case when h.store_order_id is not null then jsonb_build_object('store_order_id', h.store_order_id) else '{}'::jsonb end
          || public.uae_vat_json(h.legal_entity_id, v_inv_sub, v_vat_rate_bp, v_inv_vat, v_vat_label)
      )
      returning id into v_inv_id;
      if h.store_order_id is not null then
        update public.dropship_order_intake set invoice_id = coalesce(invoice_id, v_inv_id), updated_at = now() where store_order_id = h.store_order_id;
      end if;
    end if;

    update public.escrow_holds
       set refunded_cents = v_new_ref, status = v_status, invoice_id = coalesce(invoice_id, v_inv_id),
           dispute_resolution = case when h.status = 'disputed' then p_reason else dispute_resolution end,
           dispute_resolved_by = case when h.status = 'disputed' then p_actor else dispute_resolved_by end,
           dispute_resolved_at = case when h.status = 'disputed' then now() else dispute_resolved_at end,
           updated_at = now()
     where id = p_hold_id;

    if v_status = 'refunded' and h.store_order_id is not null then
      update public.store_orders set payment_state = 'refunded', staff_stage = 'refunded', updated_at = now() where id = h.store_order_id;
    end if;

    insert into public.escrow_hold_events (hold_id, org_id, step, title, body, amount_cents, actor_id)
    values (p_hold_id, h.org_id, 'refunded', 'Refunded to ' || replace(coalesce(p_refund_destination, 'wallet'), '_', ' '), p_reason, p_amount_cents, p_actor);

    perform write_audit('payment_protection.refunded', 'escrow_holds', p_hold_id::text,
      jsonb_build_object('amount_cents', p_amount_cents, 'status', v_status, 'credit_note_id', v_cn_id, 'invoice_id', v_inv_id, 'store_order_id', h.store_order_id, 'destination', coalesce(p_refund_destination, 'wallet'), 'reason', p_reason));
    return jsonb_build_object('hold_id', p_hold_id, 'status', v_status, 'refunded_cents', v_new_ref, 'credit_note_id', v_cn_id, 'invoice_id', v_inv_id);
  end if;
end $function$;

revoke all on function public.execute_escrow_action_internal(uuid, text, bigint, text, uuid, text) from public, anon, authenticated;
grant execute on function public.execute_escrow_action_internal(uuid, text, bigint, text, uuid, text) to service_role;

-- 5g. refund_capture: also enforces linked billable_events completed + pending cap
create or replace function public.refund_capture(p_hold uuid, p_amount_cents bigint, p_reason text, p_idem text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  h wallet_holds;
  v_be public.billable_events;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'REASON_REQUIRED'; end if;
  if coalesce(trim(p_idem), '') = '' then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  if exists(select 1 from journals where idempotency_key = 'refund:' || p_idem) then return; end if;
  select * into h from wallet_holds where id = p_hold for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  if h.status <> 'captured' then raise exception 'NOT_CAPTURED'; end if;
  if p_amount_cents is null or p_amount_cents <= 0 or h.refunded_cents + p_amount_cents > h.captured_cents then raise exception 'INVALID_AMOUNT'; end if;

  if h.billable_event_id is not null then
    select * into v_be from public.billable_events where id = h.billable_event_id for update;
    if v_be.id is not null and v_be.amount_minor is not null
       and (v_be.refunded_minor + v_be.pending_refund_minor + p_amount_cents) > v_be.amount_minor then
      raise exception 'REFUND_EXCEEDS_CAPTURED: captured %, refunded %, pending %, requested %',
        v_be.amount_minor, v_be.refunded_minor, v_be.pending_refund_minor, p_amount_cents;
    end if;
  end if;

  perform post_journal('Refund · ' || hold_subject(h.service, h.ref_type, h.ref_id) || ' · ' || p_reason, jsonb_build_array(
    jsonb_build_object('account', revenue_account(h.stream, h.currency), 'debit', p_amount_cents, 'credit', 0),
    jsonb_build_object('account', wallet_account(h.org_id, h.currency), 'debit', 0, 'credit', p_amount_cents, 'org', h.org_id)
  ), 'refund:' || p_idem, h.stream, 'wallet_hold', p_hold);
  update wallet_holds set refunded_cents = refunded_cents + p_amount_cents where id = p_hold;
  if v_be.id is not null then
    update public.billable_events
       set refunded_minor = refunded_minor + p_amount_cents,
           status = case when refunded_minor + p_amount_cents >= amount_minor then 'refunded' else status end,
           updated_at = now()
     where id = v_be.id;
  end if;
  perform audit('wallet.refund', h.org_id, h.service, h.ref_type, h.ref_id, null,
                jsonb_build_object('hold_id', p_hold, 'amount_cents', p_amount_cents, 'reason', p_reason));
end $function$;

revoke all on function public.refund_capture(uuid, bigint, text, text) from public, anon, authenticated;
grant execute on function public.refund_capture(uuid, bigint, text, text) to service_role;

-- 5h. pool_refund_deposit: prevent double refund across differing idempotency keys
create or replace function public.pool_refund_deposit(pl pool_pledges, p_memo text, p_idem text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_already bigint := 0;
begin
  if pl.deposit_minor > 0 and pl.paid_at is not null
     and not exists (
       select 1 from public.escrow_holds h
        where h.target_type = 'pool_pledge' and h.target_id = pl.id
     ) then
    perform pg_advisory_xact_lock(hashtext('pool_pledge_refund:' || pl.id::text));
    select coalesce(sum(le.debit_cents), 0)::bigint into v_already
      from public.journals j
      join public.ledger_entries le on le.journal_id = j.id
      join public.ledger_accounts la on la.id = le.account_id and la.code like 'escrow:pools%'
     where j.ref_type = 'pool_pledge' and j.ref_id = pl.id;

    if v_already + pl.deposit_minor > pl.deposit_minor then
      raise exception 'REFUND_EXCEEDS_CAP: pool pledge deposit % already refunded (% cents)', pl.id, v_already;
    end if;

    perform post_journal(p_memo, jsonb_build_array(
      jsonb_build_object('account', escrow_account(pl.currency), 'debit', pl.deposit_minor, 'credit', 0),
      jsonb_build_object('account', wallet_account(pl.org_id, pl.currency), 'debit', 0, 'credit', pl.deposit_minor, 'org', pl.org_id)
    ), p_idem, 'pools', 'pool_pledge', pl.id);
  end if;
end $function$;

revoke all on function public.pool_refund_deposit(pool_pledges, text, text) from public, anon, authenticated;
grant execute on function public.pool_refund_deposit(pool_pledges, text, text) to service_role;

-- 5i. transition_service_request: route through refund_event when billable_events exists; enforce cap on legacy refunds
create or replace function public.transition_service_request(p_id uuid, p_to service_request_status, p_reason text default null::text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  s record;
  ok boolean;
  v_ev public.billable_events;
  v_already bigint := 0;
begin
  if not can('requests','edit') then raise exception 'FORBIDDEN'; end if;
  select * into s from service_requests where id = p_id for update;
  ok := (s.status, p_to) in (
    ('requested','paid'),('requested','rejected'),('paid','accepted'),('paid','rejected'),('accepted','in_progress'),
    ('in_progress','report_ready'),('report_ready','completed'),('in_progress','completed'),('rejected','refunded'));
  if not ok then raise exception 'INVALID_TRANSITION: % → %', s.status, p_to; end if;
  update service_requests set status = p_to where id = p_id;
  if p_to = 'rejected' and s.paid_via = 'wallet' and s.fee_minor > 0 then
    select * into v_ev from public.billable_events
     where ref_type = 'service_request' and ref_id = p_id and status in ('captured', 'refunded')
     order by created_at desc limit 1;
    if v_ev.id is not null then
      perform public.refund_event(v_ev.event_key, s.fee_minor, 'svc-refund:' || p_id::text, coalesce(p_reason, 'Service request rejected'));
    else
      select coalesce(sum(le.credit_cents), 0)::bigint into v_already
        from public.journals j
        join public.ledger_entries le on le.journal_id = j.id
        join public.ledger_accounts la on la.id = le.account_id and la.code like 'wallet:%'
       where j.ref_type = 'service_request' and j.ref_id = p_id;
      if v_already + s.fee_minor > s.fee_minor then
        raise exception 'REFUND_EXCEEDS_CAP: service_request % already refunded', p_id;
      end if;
      perform post_journal('Refund · ' || s.code, jsonb_build_array(
        jsonb_build_object('account', revenue_account('service_fees', s.currency), 'debit', s.fee_minor, 'credit', 0),
        jsonb_build_object('account', wallet_account(s.org_id, s.currency), 'debit', 0, 'credit', s.fee_minor, 'org', s.org_id)
      ), 'svc-refund:' || p_id, 'service_fees', 'service_request', p_id);
    end if;
    update service_requests set status = 'refunded' where id = p_id;
  end if;
  perform log_status('service_request', p_id, s.status::text, p_to::text, p_reason);
  perform emit_event('service_request.updated', 'service_request', p_id, jsonb_build_object('org_id', s.org_id, 'to', p_to));
end $function$;

revoke all on function public.transition_service_request(uuid, service_request_status, text) from public, anon;
grant execute on function public.transition_service_request(uuid, service_request_status, text) to authenticated, service_role;

-- 5j. Refund cap audit report RPC: documents every refund path, refund_event usage, cap enforcement, and any remaining bypasses
create or replace function public.pricing_refund_cap_audit()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'paths', jsonb_build_array(
      jsonb_build_object('path', 'refund_event', 'uses_refund_event', true, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'none'),
      jsonb_build_object('path', 'refund_wallet_billable_event', 'uses_refund_event', true, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'none'),
      jsonb_build_object('path', 'rfq_reverse_charge', 'uses_refund_event', true, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'none'),
      jsonb_build_object('path', 'transition_service_request', 'uses_refund_event', true, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'legacy_pre_322_uses_direct_journal_with_cap'),
      jsonb_build_object('path', 'issue_payment_refund', 'uses_refund_event', false, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'capped_directly_not_via_refund_event'),
      jsonb_build_object('path', 'ds10_refund_execute', 'uses_refund_event', false, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'capped_directly_not_via_refund_event'),
      jsonb_build_object('path', 'ds10_reweigh_dispute_decide', 'uses_refund_event', false, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'capped_directly_not_via_refund_event'),
      jsonb_build_object('path', 'ds_order_cancel_core', 'uses_refund_event', false, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'capped_directly_not_via_refund_event'),
      jsonb_build_object('path', 'finance_act_on_escrow_hold', 'uses_refund_event', false, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'capped_directly_not_via_refund_event'),
      jsonb_build_object('path', 'execute_escrow_action_internal', 'uses_refund_event', false, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'capped_directly_not_via_refund_event'),
      jsonb_build_object('path', 'refund_capture', 'uses_refund_event', false, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'capped_directly_not_via_refund_event'),
      jsonb_build_object('path', 'pool_refund_deposit', 'uses_refund_event', false, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'capped_directly_not_via_refund_event'),
      jsonb_build_object('path', 'decide_finance_approval', 'uses_refund_event', false, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'partial_bypass_when_order_id_is_null_or_unpaid_credit_note_ar'),
      jsonb_build_object('path', 'tk_void_fee_document', 'uses_refund_event', false, 'enforces_completed_plus_pending_cap', true, 'bypass_status', 'unpaid_proforma_void_only_refuses_if_paid_cents_gt_0')
    )
  );
end $$;

revoke all on function public.pricing_refund_cap_audit() from public, anon;
grant execute on function public.pricing_refund_cap_audit() to authenticated, service_role;

-- ── 6. (f) Disputed Rollover / Proration / Refund Rules (Configurable NULL / OFF Pending Approval) ───────────
alter table public.commercial_rule_versions
  add column if not exists subscription_proration_rule text null
    check (subscription_proration_rule is null or subscription_proration_rule in ('off', 'pro_rata_half_up', 'next_cycle', 'none')),
  add column if not exists subscription_downgrade_rule text null
    check (subscription_downgrade_rule is null or subscription_downgrade_rule in ('off', 'end_of_period', 'immediate_prorate')),
  add column if not exists allowance_rollover_enabled boolean null,
  add column if not exists allowance_rollover_cap integer null
    check (allowance_rollover_cap is null or allowance_rollover_cap >= 0),
  add column if not exists pool_rollover_rule text null
    check (pool_rollover_rule is null or pool_rollover_rule in ('off', 'auto_successor', 'manual_opt_in')),
  add column if not exists rfq_fee_refund_rule text null
    check (rfq_fee_refund_rule is null or rfq_fee_refund_rule in ('off', 'octopus_cancel_only', 'always', 'never')),
  add column if not exists service_fee_refund_rule text null
    check (service_fee_refund_rule is null or service_fee_refund_rule in ('off', 'before_start_only', 'octopus_cancel_only', 'never')),
  add column if not exists subscription_refund_rule text null
    check (subscription_refund_rule is null or subscription_refund_rule in ('off', 'prorated', 'unused_full_days', 'non_refundable')),
  add column if not exists disputed_rules_status text null
    check (disputed_rules_status is null or disputed_rules_status in ('pending_approval', 'approved', 'off'));

create or replace function public.get_configurable_billing_policy_rules()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
   where status = 'active'
     and (effective_from is null or effective_from <= now())
     and (effective_to is null or effective_to > now())
   order by effective_from desc nulls last, version desc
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
end $$;

revoke all on function public.get_configurable_billing_policy_rules() from public, anon;
grant execute on function public.get_configurable_billing_policy_rules() to authenticated, service_role;
