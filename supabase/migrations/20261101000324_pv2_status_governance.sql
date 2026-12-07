-- 324 · Pricing v2 (W1 PV2-Core): Status enum, pure money/classification helpers, RBAC,
-- commercial_rule_versions, generic version-governance layer, immutable pricing_version_events,
-- and frozen accepted-quote guarantee stub (pricing_quote_freezes).
--
-- Reversible: docs/pricing-v2/wip/20261101000324_pv2_status_governance.down.sql
-- (moves to supabase/migrations/ + down/ per migration hand-off protocol).
-- Rule 5: zero existing RLS policies modified.
-- Migration-278: every function has explicit REVOKE/GRANT.
-- Migration-321: immutable helpers usable in CHECK/DEFAULT/index expressions grant EXECUTE to authenticated.

-- ───────────────────────── 1. Rate Status Enum (10 states; FREE = stored 0) ─────────────────────────
create type public.pricing_rate_status as enum (
  'UNSET',
  'DISABLED',
  'INCLUDED',
  'QUOTE_REQUIRED',
  'FIXED',
  'USAGE',
  'PERCENTAGE',
  'TIERED',
  'PASS_THROUGH',
  'INTERNAL_COST'
);

-- ───────────────────────── 2. Immutable Money Precision & Classification Helpers ─────────────────────────
create or replace function public.pricing_currency_exponent(p_currency text)
returns integer
language plpgsql
immutable
set search_path = public
as $$
declare
  v_cur text := upper(btrim(coalesce(nullif(btrim(coalesce(p_currency, '')), ''), 'USD')));
begin
  if v_cur !~ '^[A-Z]{3}$' then
    raise exception 'INVALID_CURRENCY: currency must be a 3-letter ISO code (got %)', p_currency;
  end if;
  return case v_cur
    when 'KWD' then 3
    when 'BHD' then 3
    when 'OMR' then 3
    when 'JOD' then 3
    when 'TND' then 3
    when 'JPY' then 0
    when 'KRW' then 0
    when 'VND' then 0
    else 2
  end;
end $$;

revoke all on function public.pricing_currency_exponent(text) from public, anon;
grant execute on function public.pricing_currency_exponent(text) to authenticated, service_role;

-- Symmetric round half-up (half away from zero via numeric round()) at final invoice/quote lines.
create or replace function public.pricing_round_half_up(p_amount numeric)
returns bigint
language sql
immutable
set search_path = public
as $$
  select case when p_amount is null then null else round(p_amount)::bigint end;
$$;

revoke all on function public.pricing_round_half_up(numeric) from public, anon;
grant execute on function public.pricing_round_half_up(numeric) to authenticated, service_role;

create or replace function public.pricing_round_half_up(p_amount numeric, p_currency text)
returns bigint
language plpgsql
immutable
set search_path = public
as $$
begin
  perform public.pricing_currency_exponent(p_currency);
  if p_amount is null then
    return null;
  end if;
  return round(p_amount)::bigint;
end $$;

revoke all on function public.pricing_round_half_up(numeric, text) from public, anon;
grant execute on function public.pricing_round_half_up(numeric, text) to authenticated, service_role;

create or replace function public.pricing_calc_intermediate(p_amount numeric)
returns numeric(24,8)
language sql
immutable
set search_path = public
as $$
  select case when p_amount is null then null else p_amount::numeric(24,8) end;
$$;

revoke all on function public.pricing_calc_intermediate(numeric) from public, anon;
grant execute on function public.pricing_calc_intermediate(numeric) to authenticated, service_role;

create or replace function public.pricing_major_to_minor(p_major numeric, p_currency text default 'USD')
returns bigint
language plpgsql
immutable
set search_path = public
as $$
declare
  v_exp integer := public.pricing_currency_exponent(p_currency);
begin
  if p_major is null then
    return null;
  end if;
  return round((p_major::numeric(24,8)) * power(10::numeric, v_exp))::bigint;
end $$;

revoke all on function public.pricing_major_to_minor(numeric, text) from public, anon;
grant execute on function public.pricing_major_to_minor(numeric, text) to authenticated, service_role;

create or replace function public.pricing_minor_to_major(p_minor bigint, p_currency text default 'USD')
returns numeric(24,8)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_exp integer := public.pricing_currency_exponent(p_currency);
begin
  if p_minor is null then
    return null;
  end if;
  return (p_minor::numeric / power(10::numeric, v_exp))::numeric(24,8);
end $$;

revoke all on function public.pricing_minor_to_major(bigint, text) from public, anon;
grant execute on function public.pricing_minor_to_major(bigint, text) to authenticated, service_role;

create or replace function public.pricing_apply_bp(
  p_base_minor bigint,
  p_rate_bp integer,
  p_currency text default 'USD'
)
returns bigint
language plpgsql
immutable
set search_path = public
as $$
begin
  perform public.pricing_currency_exponent(p_currency);
  if p_base_minor is null or p_rate_bp is null then
    return null;
  end if;
  if p_base_minor < 0 or p_rate_bp < 0 then
    raise exception 'INVALID_RATE_VALUE: base_minor and rate_bp must be non-negative';
  end if;
  return public.pricing_round_half_up((p_base_minor::numeric(24,8) * p_rate_bp::numeric) / 10000.0, p_currency);
end $$;

revoke all on function public.pricing_apply_bp(bigint, integer, text) from public, anon;
grant execute on function public.pricing_apply_bp(bigint, integer, text) to authenticated, service_role;

create or replace function public.pricing_convert_minor_intermediate(
  p_minor numeric,
  p_from_currency text,
  p_to_currency text,
  p_rate numeric
)
returns numeric(24,8)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_exp_from integer := public.pricing_currency_exponent(p_from_currency);
  v_exp_to integer := public.pricing_currency_exponent(p_to_currency);
begin
  if p_minor is null or p_rate is null then
    return null;
  end if;
  if p_rate <= 0 then
    raise exception 'INVALID_FX_RATE: exchange rate must be positive';
  end if;
  return (p_minor::numeric(24,8) * p_rate::numeric(24,8) * power(10::numeric, v_exp_to - v_exp_from))::numeric(24,8);
end $$;

revoke all on function public.pricing_convert_minor_intermediate(numeric, text, text, numeric) from public, anon;
grant execute on function public.pricing_convert_minor_intermediate(numeric, text, text, numeric) to authenticated, service_role;

-- Derived customer/staff state classifier:
--   NULL -> UNSET, 0 -> FREE, >0 -> CHARGEABLE (honouring explicit DISABLED / INCLUDED / QUOTE_REQUIRED / INTERNAL_COST).
create or replace function public.pricing_classify(
  p_value_minor bigint,
  p_status public.pricing_rate_status default null
)
returns text
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_value_minor is not null and p_value_minor < 0 then
    raise exception 'INVALID_RATE_VALUE: negative commercial values are rejected (%)', p_value_minor;
  end if;

  return case
    when p_status = 'DISABLED' then 'DISABLED'
    when p_status = 'INCLUDED' then 'INCLUDED'
    when p_status = 'QUOTE_REQUIRED' then 'QUOTE_REQUIRED'
    when p_status = 'INTERNAL_COST' then 'INTERNAL_COST'
    when p_status = 'UNSET' then 'UNSET'
    when p_status in ('TIERED', 'PASS_THROUGH') then
      case when p_value_minor = 0 then 'FREE' else 'CHARGEABLE' end
    else
      case
        when p_value_minor is null then 'UNSET'
        when p_value_minor = 0 then 'FREE'
        else 'CHARGEABLE'
      end
  end;
end $$;

revoke all on function public.pricing_classify(bigint, public.pricing_rate_status) from public, anon;
grant execute on function public.pricing_classify(bigint, public.pricing_rate_status) to authenticated, service_role;

-- Design §2.1 rate shape validator usable inside table CHECK constraints.
create or replace function public.pricing_rate_shape_valid(
  p_status public.pricing_rate_status,
  p_amount_minor bigint,
  p_rate_bp integer,
  p_currency text,
  p_min_amount_minor bigint,
  p_max_amount_minor bigint,
  p_published boolean
)
returns boolean
language sql
immutable
set search_path = public
as $$
  select
    (p_amount_minor is null or p_amount_minor >= 0)
    and (p_rate_bp is null or p_rate_bp >= 0)
    and (p_min_amount_minor is null or p_min_amount_minor >= 0)
    and (p_max_amount_minor is null or (p_max_amount_minor >= 0 and (p_min_amount_minor is null or p_max_amount_minor >= p_min_amount_minor)))
    and (
      p_status not in ('UNSET', 'DISABLED', 'INCLUDED', 'QUOTE_REQUIRED')
      or (p_amount_minor is null and p_rate_bp is null and p_min_amount_minor is null and p_max_amount_minor is null)
    )
    and (
      p_status not in ('FIXED', 'USAGE')
      or (p_amount_minor is not null and p_amount_minor >= 0 and nullif(btrim(coalesce(p_currency, '')), '') is not null)
    )
    and (
      p_status <> 'PERCENTAGE'
      or (p_rate_bp is not null and p_rate_bp >= 0)
    )
    and (
      p_status <> 'TIERED'
      or p_amount_minor is null
    )
    and (
      p_status <> 'PASS_THROUGH'
      or (p_amount_minor is null and (p_rate_bp is null or p_rate_bp >= 0))
    )
    and (
      p_status <> 'INTERNAL_COST'
      or coalesce(p_published, false) = false
    );
$$;

revoke all on function public.pricing_rate_shape_valid(public.pricing_rate_status, bigint, integer, text, bigint, bigint, boolean) from public, anon;
grant execute on function public.pricing_rate_shape_valid(public.pricing_rate_status, bigint, integer, text, bigint, bigint, boolean) to authenticated, service_role;

create or replace function public.pricing_sanitise_csv_cell(p_val text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v text := btrim(replace(replace(coalesce(p_val, ''), E'\t', ' '), E'\r', ' '));
begin
  while length(v) > 0 and left(v, 1) in ('=', '+', '-', '@') loop
    v := ltrim(substr(v, 2));
  end loop;
  return '"' || replace(v, '"', '""') || '"';
end $$;

revoke all on function public.pricing_sanitise_csv_cell(text) from public, anon;
grant execute on function public.pricing_sanitise_csv_cell(text) to authenticated, service_role;

-- ───────────────────────── 3. RBAC: pricing Permission Area & Helpers ─────────────────────────
alter table public.role_permissions drop constraint if exists role_permissions_action_check;
alter table public.role_permissions add constraint role_permissions_action_check
  check (action = any (array[
    'view','create','edit','delete','approve','export','backup','download',
    'request_restore','approve_restore','reply','take_over','close','reassign',
    'configure','propose','publish'
  ]));

insert into public.permission_areas (code, name, sort)
values ('pricing', 'Pricing & calculators', 23)
on conflict (code) do nothing;

insert into public.role_permissions (role_code, area, action) values
  ('finance', 'pricing', 'view'),
  ('finance', 'pricing', 'propose'),
  ('finance', 'pricing', 'approve'),
  ('finance', 'pricing', 'publish')
on conflict do nothing;

create or replace function public.pricing_can(p_action text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
    or (
      auth.uid() is not null
      and public.is_staff()
      and not public.distributor_restricted()
      and (
        public.is_admin()
        or case p_action
          when 'view' then
            public.has_permission(auth.uid(), 'pricing', 'view')
            or public.has_permission(auth.uid(), 'services', 'view')
            or public.has_permission(auth.uid(), 'finance', 'view')
          when 'propose' then
            public.has_permission(auth.uid(), 'pricing', 'propose')
            or public.has_permission(auth.uid(), 'pricing', 'create')
            or public.has_permission(auth.uid(), 'pricing', 'edit')
            or public.has_permission(auth.uid(), 'finance', 'edit')
            or public.has_permission(auth.uid(), 'services', 'edit')
            or public.warehouse_can_edit()
            or public.rate_card_can_edit()
          when 'approve' then
            public.has_permission(auth.uid(), 'pricing', 'approve')
            or public.has_permission(auth.uid(), 'finance', 'approve')
          when 'publish' then
            public.has_permission(auth.uid(), 'pricing', 'publish')
            or public.has_permission(auth.uid(), 'pricing', 'configure')
            or public.has_permission(auth.uid(), 'finance', 'approve')
          when 'export' then
            public.has_permission(auth.uid(), 'pricing', 'view')
            or public.has_permission(auth.uid(), 'finance', 'export')
            or public.has_permission(auth.uid(), 'dashboard', 'export')
          else
            public.has_permission(auth.uid(), 'pricing', p_action)
        end
      )
    );
$$;

revoke all on function public.pricing_can(text) from public, anon;
grant execute on function public.pricing_can(text) to authenticated, service_role;

create or replace function public.pricing_other_approvers()
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.pricing_can('view') then
    raise exception 'FORBIDDEN';
  end if;
  return (
    select count(distinct u.id)::int
      from auth.users u
      left join public.profiles pr on pr.id = u.id
     where u.id is distinct from auth.uid()
       and u.deleted_at is null
       and (u.banned_until is null or u.banned_until < now())
       and coalesce(pr.active, true) = true
       and (
         exists (select 1 from public.user_roles r where r.user_id = u.id and r.role_code = 'admin')
         or exists (
           select 1 from public.user_roles r
           join public.role_permissions rp on rp.role_code = r.role_code
           where r.user_id = u.id
             and (
               (rp.area = 'pricing' and rp.action = 'approve')
               or (rp.area = 'finance' and rp.action = 'approve')
             )
         )
       )
  );
end $$;

revoke all on function public.pricing_other_approvers() from public, anon;
grant execute on function public.pricing_other_approvers() to authenticated, service_role;

-- ───────────────────────── 4. commercial_rule_versions (All rate fields default NULL) ─────────────────────────
create table public.commercial_rule_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  published boolean not null default false,
  effective_from timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.commercial_rule_versions(id),
  rollback_of_version_id uuid null references public.commercial_rule_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person', 'owner_override', 'rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Typed nullable commercial parameters (ZERO prefilled values; CHECK >= 0)
  sourcing_commission_bp integer null check (sourcing_commission_bp is null or sourcing_commission_bp >= 0),
  sourcing_commission_flat_minor bigint null check (sourcing_commission_flat_minor is null or sourcing_commission_flat_minor >= 0),
  sourcing_commission_mode text null check (sourcing_commission_mode is null or sourcing_commission_mode in ('bp', 'flat', 'max_of', 'sum')),
  default_catalog_markup_bp integer null check (default_catalog_markup_bp is null or default_catalog_markup_bp >= 0),
  pool_markup_bp integer null check (pool_markup_bp is null or pool_markup_bp >= 0),
  pool_min_margin_bp integer null check (pool_min_margin_bp is null or pool_min_margin_bp >= 0),
  pool_deposit_bp integer null check (pool_deposit_bp is null or (pool_deposit_bp >= 0 and pool_deposit_bp <= 10000)),
  pool_pledge_expiry_minutes integer null check (pool_pledge_expiry_minutes is null or pool_pledge_expiry_minutes >= 0),
  pool_default_free_storage_days integer null check (pool_default_free_storage_days is null or pool_default_free_storage_days >= 0),
  tk_am_waiver_threshold_minor bigint null check (tk_am_waiver_threshold_minor is null or tk_am_waiver_threshold_minor >= 0),
  tk_deposit_bp integer null check (tk_deposit_bp is null or (tk_deposit_bp >= 0 and tk_deposit_bp <= 10000)),
  tk_approval_multiplier numeric(10,4) null check (tk_approval_multiplier is null or tk_approval_multiplier >= 0),
  tk_interest_threshold_minor bigint null check (tk_interest_threshold_minor is null or tk_interest_threshold_minor >= 0),
  shipping_b2b_markup_bp integer null check (shipping_b2b_markup_bp is null or shipping_b2b_markup_bp >= 0),
  shipping_tk_markup_bp integer null check (shipping_tk_markup_bp is null or shipping_tk_markup_bp >= 0),
  shipping_3pl_markup_bp integer null check (shipping_3pl_markup_bp is null or shipping_3pl_markup_bp >= 0),
  ds_shipping_markup_bp integer null check (ds_shipping_markup_bp is null or ds_shipping_markup_bp >= 0),
  ds_markup_bp integer null check (ds_markup_bp is null or ds_markup_bp >= 0),
  ds_min_margin_bp integer null check (ds_min_margin_bp is null or ds_min_margin_bp >= 0),
  ds_handling_days integer null check (ds_handling_days is null or ds_handling_days >= 0),
  fx_spread_bp integer null check (fx_spread_bp is null or fx_spread_bp >= 0),
  wallet_min_topup_minor bigint null check (wallet_min_topup_minor is null or wallet_min_topup_minor >= 0),
  wallet_max_topup_minor bigint null check (
    wallet_max_topup_minor is null
    or (wallet_max_topup_minor >= 0 and (wallet_min_topup_minor is null or wallet_max_topup_minor >= wallet_min_topup_minor))
  ),
  wallet_auto_release_days integer null check (wallet_auto_release_days is null or wallet_auto_release_days >= 0),
  escrow_auto_release_days integer null check (escrow_auto_release_days is null or escrow_auto_release_days >= 0),
  late_fee_enabled boolean not null default false,
  late_fee_bp integer null check (late_fee_bp is null or late_fee_bp >= 0),
  late_fee_grace_days integer null check (late_fee_grace_days is null or late_fee_grace_days >= 0),
  pay_later_grace_days integer null check (pay_later_grace_days is null or pay_later_grace_days >= 0),
  approval_threshold_minor bigint null check (approval_threshold_minor is null or approval_threshold_minor >= 0),
  approval_threshold_currency char(3) null check (approval_threshold_currency is null or approval_threshold_currency ~ '^[A-Z]{3}$'),
  internal_cost_only_note text null,

  constraint commercial_rule_versions_scope_ver_uniq unique (scope_key, version),
  constraint commercial_rule_versions_internal_unpublishable check (rate_status <> 'INTERNAL_COST' or published = false),
  constraint commercial_rule_versions_two_person check (
    approved_by is null
    or approved_by <> proposed_by
    or (approval_kind in ('owner_override', 'rollback_restore') and override_reason is not null)
  ),
  constraint commercial_rule_versions_override_shape check (
    (approval_kind in ('owner_override', 'rollback_restore')) = (override_reason is not null)
  )
);

create unique index commercial_rule_versions_one_active_idx
  on public.commercial_rule_versions (scope_key)
  where status = 'active';

create index commercial_rule_versions_scheduled_idx
  on public.commercial_rule_versions (effective_from)
  where status = 'scheduled';

alter table public.commercial_rule_versions enable row level security;
revoke all on table public.commercial_rule_versions from public, anon;
grant select on table public.commercial_rule_versions to authenticated;
create policy commercial_rule_versions_staff_read
  on public.commercial_rule_versions
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'view')
      or public.can('finance', 'view')
      or public.can('services', 'view')
      or public.is_admin()
    )
  );

-- ───────────────────────── 5. Generic Governed Table Registry & Immutable History ─────────────────────────
create table public.pricing_governed_tables (
  table_name text primary key,
  scope_column text not null default 'scope_key',
  status_column text not null default 'status',
  version_column text not null default 'version',
  published_column text not null default 'published',
  impact_domain text not null default 'platform',
  created_at timestamptz not null default now()
);

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('commercial_rule_versions', 'platform')
on conflict (table_name) do nothing;

alter table public.pricing_governed_tables enable row level security;
revoke all on table public.pricing_governed_tables from public, anon;
grant select on table public.pricing_governed_tables to authenticated;
create policy pricing_governed_tables_staff_read
  on public.pricing_governed_tables
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
  );

create table public.pricing_version_events (
  id uuid primary key default gen_random_uuid(),
  target_table text not null,
  version_id uuid not null,
  scope_key text not null default 'default',
  version_number integer null,
  event_type text not null check (
    event_type in (
      'created','updated_draft','copied','submitted','approved','owner_override_approved',
      'rejected','withdrawn','scheduled','activated','superseded','rolled_back',
      'cancelled','published','unpublished'
    )
  ),
  from_status text null,
  to_status text not null,
  actor_id uuid null,
  approval_kind text null,
  reason text null,
  effective_from timestamptz null,
  effective_timezone text null,
  snapshot jsonb null,
  created_at timestamptz not null default now()
);

create index pricing_version_events_target_idx
  on public.pricing_version_events (target_table, version_id, created_at desc);

alter table public.pricing_version_events enable row level security;
revoke all on table public.pricing_version_events from public, anon;
grant select on table public.pricing_version_events to authenticated;
create policy pricing_version_events_staff_read
  on public.pricing_version_events
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'view')
      or public.can('finance', 'view')
      or public.can('services', 'view')
      or public.is_admin()
    )
  );

-- Append-only enforcement on pricing_version_events (history is NEVER mutable).
create or replace function public.guard_pricing_version_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'PRICING_HISTORY_IMMUTABLE: pricing_version_events rows cannot be modified or deleted';
end $$;

revoke all on function public.guard_pricing_version_events() from public, anon, authenticated;
grant execute on function public.guard_pricing_version_events() to service_role;

create trigger trg_guard_pricing_version_events
  before update or delete on public.pricing_version_events
  for each row execute function public.guard_pricing_version_events();

-- Reusable row-level version guard trigger function for commercial_rule_versions (and future W2 governed tables).
create or replace function public.guard_pricing_governed_version()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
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
    if v_new_vals is distinct from v_old_vals then
      raise exception 'PRICING_VERSION_IMMUTABLE: active version values are locked';
    end if;
    if new.status = 'active' then
      -- Only publication flag toggle via pricing_publish_version is allowed while remaining active
      if (v_new - array['published','published_by','published_at','updated_at'])
         is distinct from (v_old - array['published','published_by','published_at','updated_at']) then
        raise exception 'PRICING_ACTIVE_LOCKED: active version cannot alter approval or effective fields';
      end if;
    elsif new.status = 'superseded' then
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
end $$;

revoke all on function public.guard_pricing_governed_version() from public, anon, authenticated;
grant execute on function public.guard_pricing_governed_version() to service_role;

create trigger trg_guard_commercial_rule_versions
  before update or delete on public.commercial_rule_versions
  for each row execute function public.guard_pricing_governed_version();

-- ───────────────────────── 6. Frozen Accepted-Quote Guarantee Hook ─────────────────────────
create table public.pricing_quote_freezes (
  id uuid primary key default gen_random_uuid(),
  target_type text not null check (
    target_type in ('quote','order','store_order','brand_quote','tk_quote','pool','proforma','invoice','service_request','rfq')
  ),
  target_id uuid not null,
  calc_code text not null,
  calculation_version integer not null default 1 check (calculation_version > 0),
  calculation_id uuid null,
  rate_version_table text not null default 'commercial_rule_versions',
  rate_version_ids uuid[] not null default '{}',
  commercial_rule_version_id uuid null references public.commercial_rule_versions(id),
  fx_rate_id uuid null,
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  inputs_snapshot jsonb not null default '{}'::jsonb,
  frozen_payload jsonb not null default '{}'::jsonb,
  frozen_by uuid null,
  frozen_at timestamptz not null default now(),
  constraint pricing_quote_freezes_target_uniq unique (target_type, target_id)
);

alter table public.pricing_quote_freezes enable row level security;
revoke all on table public.pricing_quote_freezes from public, anon;
grant select on table public.pricing_quote_freezes to authenticated;
create policy pricing_quote_freezes_staff_read
  on public.pricing_quote_freezes
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'view')
      or public.can('finance', 'view')
      or public.can('orders', 'view')
      or public.is_admin()
    )
  );

create or replace function public.guard_pricing_quote_freezes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'PRICING_FREEZE_IMMUTABLE: frozen quote calculation references cannot be altered or deleted';
end $$;

revoke all on function public.guard_pricing_quote_freezes() from public, anon, authenticated;
grant execute on function public.guard_pricing_quote_freezes() to service_role;

create trigger trg_guard_pricing_quote_freezes
  before update or delete on public.pricing_quote_freezes
  for each row execute function public.guard_pricing_quote_freezes();

create or replace function public.pricing_freeze_calculation(
  p_target_type text,
  p_target_id uuid,
  p_calc_code text,
  p_rate_version_ids uuid[],
  p_commercial_rule_version_id uuid default null,
  p_fx_rate_id uuid default null,
  p_currency text default 'USD',
  p_inputs_snapshot jsonb default '{}'::jsonb,
  p_frozen_payload jsonb default '{}'::jsonb,
  p_calculation_id uuid default null,
  p_rate_version_table text default 'commercial_rule_versions',
  p_calculation_version integer default 1
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing uuid;
  v_id uuid;
  v_cur text := upper(btrim(coalesce(nullif(btrim(coalesce(p_currency, '')), ''), 'USD')));
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role'
     and not (auth.uid() is not null and public.is_staff() and not public.distributor_restricted()) then
    raise exception 'FORBIDDEN';
  end if;
  if p_target_id is null then
    raise exception 'INVALID_INPUT: target_id required';
  end if;
  perform public.pricing_currency_exponent(v_cur);

  select id into v_existing
    from public.pricing_quote_freezes
   where target_type = p_target_type
     and target_id = p_target_id;

  if v_existing is not null then
    return v_existing;
  end if;

  insert into public.pricing_quote_freezes (
    target_type, target_id, calc_code, calculation_version, calculation_id,
    rate_version_table, rate_version_ids, commercial_rule_version_id, fx_rate_id,
    currency, inputs_snapshot, frozen_payload, frozen_by
  ) values (
    p_target_type, p_target_id, coalesce(nullif(btrim(p_calc_code), ''), 'manual'),
    greatest(coalesce(p_calculation_version, 1), 1), p_calculation_id,
    coalesce(nullif(btrim(p_rate_version_table), ''), 'commercial_rule_versions'),
    coalesce(p_rate_version_ids, '{}'), p_commercial_rule_version_id, p_fx_rate_id,
    v_cur, coalesce(p_inputs_snapshot, '{}'::jsonb), coalesce(p_frozen_payload, '{}'::jsonb), auth.uid()
  )
  returning id into v_id;

  perform public.write_audit(
    'pricing.quote_frozen',
    'pricing_quote_freezes',
    v_id::text,
    jsonb_build_object(
      'target_type', p_target_type,
      'target_id', p_target_id,
      'calc_code', p_calc_code,
      'rate_version_ids', coalesce(p_rate_version_ids, '{}'),
      'commercial_rule_version_id', p_commercial_rule_version_id
    )
  );

  return v_id;
end $$;

revoke all on function public.pricing_freeze_calculation(text, uuid, text, uuid[], uuid, uuid, text, jsonb, jsonb, uuid, text, integer) from public, anon;
grant execute on function public.pricing_freeze_calculation(text, uuid, text, uuid[], uuid, uuid, text, jsonb, jsonb, uuid, text, integer) to authenticated, service_role;

create or replace function public.pricing_get_quote_freeze(
  p_target_type text,
  p_target_id uuid
)
returns public.pricing_quote_freezes
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_row public.pricing_quote_freezes;
begin
  if not public.pricing_can('view') then
    raise exception 'FORBIDDEN';
  end if;
  select * into v_row
    from public.pricing_quote_freezes
   where target_type = p_target_type
     and target_id = p_target_id;
  return v_row;
end $$;

revoke all on function public.pricing_get_quote_freeze(text, uuid) from public, anon;
grant execute on function public.pricing_get_quote_freeze(text, uuid) to authenticated, service_role;

-- ───────────────────────── 7. Internal Governance Helpers (service_role only) ─────────────────────────
create or replace function public._pricing_governed_whitelist(p_table text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tbl text := coalesce(nullif(btrim(coalesce(p_table, '')), ''), 'commercial_rule_versions');
begin
  if v_tbl not in (
    'commercial_rule_versions',
    'service_rate_versions',
    'tk_service_versions',
    'brand_rate_versions',
    'wh_material_rate_versions',
    'ad_placement_versions',
    'partner_rule_versions',
    'subscription_plan_versions',
    'insurance_rate_versions'
  ) then
    raise exception 'INVALID_GOVERNED_TABLE: % is not governed by Pricing v2', v_tbl;
  end if;
  if to_regclass(format('public.%I', v_tbl)) is null then
    raise exception 'TABLE_NOT_DEPLOYED: % does not exist yet', v_tbl;
  end if;
  return v_tbl;
end $$;

revoke all on function public._pricing_governed_whitelist(text) from public, anon, authenticated;
grant execute on function public._pricing_governed_whitelist(text) to service_role;

create or replace function public._pricing_inspect_whitelist(p_table text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tbl text := coalesce(nullif(btrim(coalesce(p_table, '')), ''), 'commercial_rule_versions');
begin
  if v_tbl not in (
    'commercial_rule_versions',
    'service_rate_versions',
    'tk_service_versions',
    'brand_rate_versions',
    'wh_material_rate_versions',
    'ad_placement_versions',
    'partner_rule_versions',
    'subscription_plan_versions',
    'insurance_rate_versions',
    'fee_versions',
    'wh_rate_versions',
    'shipping_rate_cards'
  ) then
    raise exception 'INVALID_INSPECT_TABLE: % is not a whitelisted pricing table', v_tbl;
  end if;
  if to_regclass(format('public.%I', v_tbl)) is null then
    raise exception 'TABLE_NOT_DEPLOYED: % does not exist yet', v_tbl;
  end if;
  return v_tbl;
end $$;

revoke all on function public._pricing_inspect_whitelist(text) from public, anon, authenticated;
grant execute on function public._pricing_inspect_whitelist(text) to service_role;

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
    'id','scope_key','version','status','published','effective_from','effective_timezone',
    'superseded_at','supersedes_version_id','rollback_of_version_id','note','reject_reason',
    'proposed_by','submitted_by','submitted_at','approved_by','approved_at',
    'approval_kind','override_reason','published_by','published_at','created_at','updated_at'
  ];
  v_key text;
  v_udt text;
  v_sql_type text;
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
      execute format('update public.%I set %I = null, updated_at = now() where id = $1', v_tbl, v_key)
        using p_id;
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
      execute format('update public.%I set %I = ($1 -> %L), updated_at = now() where id = $2', v_tbl, v_key, v_key)
        using p_payload, p_id;
    elsif v_sql_type = '_text' then
      execute format(
        'update public.%I set %I = coalesce((select array_agg(x) from jsonb_array_elements_text($1 -> %L) x), ''{}''::text[]), updated_at = now() where id = $2',
        v_tbl, v_key, v_key
      ) using p_payload, p_id;
    elsif v_sql_type = '_uuid' then
      execute format(
        'update public.%I set %I = coalesce((select array_agg(x::uuid) from jsonb_array_elements_text($1 -> %L) x), ''{}''::uuid[]), updated_at = now() where id = $2',
        v_tbl, v_key, v_key
      ) using p_payload, p_id;
    else
      execute format(
        'update public.%I set %I = ($1 ->> %L)::%s, updated_at = now() where id = $2',
        v_tbl, v_key, v_key, v_sql_type
      ) using p_payload, p_id;
    end if;
  end loop;
end $$;

revoke all on function public._pricing_apply_payload(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public._pricing_apply_payload(text, uuid, jsonb) to service_role;

create or replace function public._pricing_log_version_event(
  p_table text,
  p_version_id uuid,
  p_scope_key text,
  p_version_number integer,
  p_event_type text,
  p_from_status text,
  p_to_status text,
  p_actor_id uuid,
  p_approval_kind text default null,
  p_reason text default null,
  p_effective_from timestamptz default null,
  p_effective_timezone text default null,
  p_snapshot jsonb default null
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.pricing_version_events (
    target_table, version_id, scope_key, version_number, event_type,
    from_status, to_status, actor_id, approval_kind, reason,
    effective_from, effective_timezone, snapshot
  ) values (
    p_table, p_version_id, coalesce(p_scope_key, 'default'), p_version_number, p_event_type,
    p_from_status, p_to_status, p_actor_id, p_approval_kind, p_reason,
    p_effective_from, p_effective_timezone, p_snapshot
  );
$$;

revoke all on function public._pricing_log_version_event(text, uuid, text, integer, text, text, text, uuid, text, text, timestamptz, text, jsonb) from public, anon, authenticated;
grant execute on function public._pricing_log_version_event(text, uuid, text, integer, text, text, text, uuid, text, text, timestamptz, text, jsonb) to service_role;

-- ───────────────────────── 8. Generic Version-Governance RPCs ─────────────────────────

create or replace function public.pricing_create_draft(
  p_table text default 'commercial_rule_versions',
  p_payload jsonb default '{}'::jsonb,
  p_scope_key text default 'default',
  p_note text default null,
  p_published boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_scope text := coalesce(nullif(btrim(coalesce(p_scope_key, '')), ''), 'default');
  v_uid uuid := auth.uid();
  v_ver integer;
  v_id uuid;
  v_row jsonb;
begin
  if not public.pricing_can('propose') then
    raise exception 'FORBIDDEN';
  end if;
  if coalesce(p_published, false) and not public.pricing_can('publish') then
    raise exception 'FORBIDDEN: pricing:publish permission required to mark version published';
  end if;
  perform public.require_step_up();
  if v_uid is null then
    raise exception 'ACTOR_REQUIRED: authenticated staff actor required to propose a pricing version';
  end if;

  execute format('select coalesce(max(version), 0) + 1 from public.%I where scope_key = $1', v_tbl)
    into v_ver using v_scope;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      'insert into public.%I (scope_key, version, status, published, note, proposed_by) values ($1, $2, ''draft'', $3, $4, $5) returning id',
      v_tbl
    ) into v_id using v_scope, v_ver, coalesce(p_published, false), nullif(btrim(coalesce(p_note, '')), ''), v_uid;

    perform public._pricing_apply_payload(v_tbl, v_id, coalesce(p_payload, '{}'::jsonb));
    execute format('select to_jsonb(r) from public.%I r where id = $1', v_tbl) into v_row using v_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  perform public._pricing_log_version_event(
    v_tbl, v_id, v_scope, v_ver, 'created', null, 'draft', v_uid,
    null, nullif(btrim(coalesce(p_note, '')), ''), null, null, v_row
  );
  perform public.write_audit(
    'pricing_version.draft_created', v_tbl, v_id::text,
    jsonb_build_object('scope_key', v_scope, 'version', v_ver)
  );

  return v_id;
end $$;

revoke all on function public.pricing_create_draft(text, jsonb, text, text, boolean) from public, anon;
grant execute on function public.pricing_create_draft(text, jsonb, text, text, boolean) to authenticated, service_role;

create or replace function public.pricing_update_draft(
  p_table text,
  p_id uuid,
  p_payload jsonb,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_cur jsonb;
  v_after jsonb;
begin
  if not public.pricing_can('propose') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();

  execute format('select to_jsonb(r) from public.%I r where id = $1 for update', v_tbl)
    into v_cur using p_id;
  if v_cur is null then
    raise exception 'NOT_FOUND';
  end if;
  if (v_cur ->> 'status') <> 'draft' then
    raise exception 'PRICING_NOT_DRAFT: only draft versions can be edited (got %)', v_cur ->> 'status';
  end if;
  if v_uid is not null and (v_cur ->> 'proposed_by')::uuid <> v_uid and not public.is_admin() then
    raise exception 'NOT_YOURS: only the proposer or an admin may edit a draft version';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    perform public._pricing_apply_payload(v_tbl, p_id, coalesce(p_payload, '{}'::jsonb));
    if p_note is not null then
      execute format('update public.%I set note = $1, updated_at = now() where id = $2', v_tbl)
        using nullif(btrim(p_note), ''), p_id;
    end if;
    execute format('select to_jsonb(r) from public.%I r where id = $1', v_tbl) into v_after using p_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  perform public._pricing_log_version_event(
    v_tbl, p_id, v_after ->> 'scope_key', (v_after ->> 'version')::integer,
    'updated_draft', 'draft', 'draft', v_uid, null, nullif(btrim(coalesce(p_note, '')), ''),
    null, null, v_after
  );
  perform public.write_audit(
    'pricing_version.draft_updated', v_tbl, p_id::text,
    jsonb_build_object('version', (v_after ->> 'version')::integer)
  );

  return jsonb_build_object('id', p_id, 'version', (v_after ->> 'version')::integer, 'status', 'draft');
end $$;

revoke all on function public.pricing_update_draft(text, uuid, jsonb, text) from public, anon;
grant execute on function public.pricing_update_draft(text, uuid, jsonb, text) to authenticated, service_role;

create or replace function public.pricing_copy_version(
  p_table text,
  p_source_id uuid,
  p_overrides jsonb default '{}'::jsonb,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_src jsonb;
  v_protected text[] := array[
    'id','scope_key','version','status','published','effective_from','effective_timezone',
    'superseded_at','supersedes_version_id','rollback_of_version_id','note','reject_reason',
    'proposed_by','submitted_by','submitted_at','approved_by','approved_at',
    'approval_kind','override_reason','published_by','published_at','created_at','updated_at'
  ];
  v_base_payload jsonb := '{}'::jsonb;
  v_col text;
  v_ver integer;
  v_id uuid;
  v_scope text;
  v_row jsonb;
begin
  if not public.pricing_can('propose') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_uid is null then
    raise exception 'ACTOR_REQUIRED';
  end if;

  execute format('select to_jsonb(r) from public.%I r where id = $1', v_tbl)
    into v_src using p_source_id;
  if v_src is null then
    raise exception 'NOT_FOUND';
  end if;

  v_scope := coalesce(v_src ->> 'scope_key', 'default');

  for v_col in
    select c.column_name
      from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_tbl
       and not (c.column_name = any(v_protected))
  loop
    v_base_payload := v_base_payload || jsonb_build_object(v_col, v_src -> v_col);
  end loop;

  if p_overrides is not null and p_overrides <> '{}'::jsonb then
    v_base_payload := v_base_payload || p_overrides;
  end if;

  execute format('select coalesce(max(version), 0) + 1 from public.%I where scope_key = $1', v_tbl)
    into v_ver using v_scope;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      'insert into public.%I (scope_key, version, status, published, note, proposed_by) values ($1, $2, ''draft'', false, $3, $4) returning id',
      v_tbl
    ) into v_id using v_scope, v_ver, coalesce(nullif(btrim(coalesce(p_note, '')), ''), format('Copied from v%s', v_src ->> 'version')), v_uid;

    perform public._pricing_apply_payload(v_tbl, v_id, v_base_payload);
    execute format('select to_jsonb(r) from public.%I r where id = $1', v_tbl) into v_row using v_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  perform public._pricing_log_version_event(
    v_tbl, v_id, v_scope, v_ver, 'copied', null, 'draft', v_uid,
    null, format('Copied from %s', p_source_id), null, null, v_row
  );
  perform public.write_audit(
    'pricing_version.copied', v_tbl, v_id::text,
    jsonb_build_object('source_id', p_source_id, 'source_version', (v_src ->> 'version')::integer, 'new_version', v_ver)
  );

  return v_id;
end $$;

revoke all on function public.pricing_copy_version(text, uuid, jsonb, text) from public, anon;
grant execute on function public.pricing_copy_version(text, uuid, jsonb, text) to authenticated, service_role;

create or replace function public.pricing_submit_version(
  p_table text,
  p_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_cur jsonb;
  v_after jsonb;
begin
  if not public.pricing_can('propose') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();

  execute format('select to_jsonb(r) from public.%I r where id = $1 for update', v_tbl)
    into v_cur using p_id;
  if v_cur is null then
    raise exception 'NOT_FOUND';
  end if;
  if (v_cur ->> 'status') <> 'draft' then
    raise exception 'PRICING_BAD_STATUS: only draft versions can be submitted (got %)', v_cur ->> 'status';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      'update public.%I set status = ''submitted'', submitted_by = coalesce($1, proposed_by), submitted_at = now(), note = coalesce($2, note), updated_at = now() where id = $3 returning to_jsonb(%I)',
      v_tbl, v_tbl
    ) into v_after using v_uid, nullif(btrim(coalesce(p_note, '')), ''), p_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  perform public._pricing_log_version_event(
    v_tbl, p_id, v_after ->> 'scope_key', (v_after ->> 'version')::integer,
    'submitted', 'draft', 'submitted', coalesce(v_uid, (v_cur ->> 'proposed_by')::uuid),
    null, nullif(btrim(coalesce(p_note, '')), ''), null, null, v_after
  );
  perform public.write_audit(
    'pricing_version.submitted', v_tbl, p_id::text,
    jsonb_build_object('version', (v_after ->> 'version')::integer, 'scope_key', v_after ->> 'scope_key')
  );

  return jsonb_build_object('id', p_id, 'status', 'submitted', 'version', (v_after ->> 'version')::integer);
end $$;

revoke all on function public.pricing_submit_version(text, uuid, text) from public, anon;
grant execute on function public.pricing_submit_version(text, uuid, text) to authenticated, service_role;

create or replace function public.pricing_approve_version(
  p_table text,
  p_id uuid,
  p_note text default null,
  p_effective_from timestamptz default null,
  p_effective_timezone text default 'UTC',
  p_activate_now boolean default false,
  p_owner_override boolean default false,
  p_override_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_cur jsonb;
  v_after jsonb;
  v_scope text;
  v_tz text := coalesce(nullif(btrim(coalesce(p_effective_timezone, '')), ''), 'UTC');
  v_is_self boolean;
  v_kind text := 'second_person';
  v_reason text := nullif(btrim(coalesce(p_override_reason, '')), '');
  v_target_status text;
  v_superseded_id uuid;
  v_superseded_ver integer;
begin
  if not public.pricing_can('approve') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_uid is null then
    raise exception 'ACTOR_REQUIRED: authenticated approver required';
  end if;

  if not exists (select 1 from pg_timezone_names where name = v_tz) then
    raise exception 'INVALID_TIMEZONE: unknown timezone %', v_tz;
  end if;

  execute format('select to_jsonb(r) from public.%I r where id = $1 for update', v_tbl)
    into v_cur using p_id;
  if v_cur is null then
    raise exception 'NOT_FOUND';
  end if;
  if (v_cur ->> 'status') <> 'submitted' then
    raise exception 'PRICING_BAD_STATUS: only submitted versions can be approved (got %)', v_cur ->> 'status';
  end if;

  v_scope := v_cur ->> 'scope_key';
  v_is_self := ((v_cur ->> 'proposed_by')::uuid = v_uid);

  if coalesce(p_owner_override, false) and not public.is_admin() then
    raise exception 'FORBIDDEN: only an admin may use owner override';
  end if;

  if v_is_self then
    if not public.is_admin() then
      raise exception 'TWO_PERSON_REQUIRED: approver must be different from proposer';
    end if;
    if not coalesce(p_owner_override, false) then
      raise exception 'TWO_PERSON_REQUIRED: approver must be different from proposer (or invoke owner override)';
    end if;
    if v_reason is null or length(v_reason) < 10 then
      raise exception 'REASON_REQUIRED: owner override requires a reason of at least 10 characters';
    end if;
    v_kind := 'owner_override';
  else
    if coalesce(p_owner_override, false) then
      if v_reason is null or length(v_reason) < 10 then
        raise exception 'REASON_REQUIRED: owner override requires a reason of at least 10 characters';
      end if;
      v_kind := 'second_person';
      v_reason := null;
    else
      v_reason := null;
    end if;
  end if;

  if p_effective_from is not null and p_effective_from > now() then
    if coalesce(p_activate_now, false) then
      raise exception 'CANNOT_ACTIVATE_FUTURE_SCHEDULE: effective_from is in the future';
    end if;
    v_target_status := 'scheduled';
  elsif coalesce(p_activate_now, false) or (p_effective_from is not null and p_effective_from <= now()) then
    v_target_status := 'active';
  else
    v_target_status := 'approved';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    if v_target_status = 'active' then
      execute format(
        'update public.%I set status = ''superseded'', superseded_at = now(), updated_at = now() where scope_key = $1 and status = ''active'' returning id, version',
        v_tbl
      ) into v_superseded_id, v_superseded_ver using v_scope;
    end if;

    execute format(
      'update public.%I set status = $1, approved_by = $2, approved_at = now(), approval_kind = $3, override_reason = $4, effective_from = $5, effective_timezone = $6, supersedes_version_id = coalesce($7, supersedes_version_id), note = coalesce($8, note), updated_at = now() where id = $9 returning to_jsonb(%I)',
      v_tbl, v_tbl
    ) into v_after using
      v_target_status,
      v_uid,
      v_kind,
      v_reason,
      case when v_target_status = 'active' then coalesce(p_effective_from, now()) else p_effective_from end,
      v_tz,
      v_superseded_id,
      nullif(btrim(coalesce(p_note, '')), ''),
      p_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  if v_superseded_id is not null then
    perform public._pricing_log_version_event(
      v_tbl, v_superseded_id, v_scope, v_superseded_ver,
      'superseded', 'active', 'superseded', v_uid,
      v_kind, format('Superseded by v%s', (v_after ->> 'version')), now(), v_tz, null
    );
  end if;

  perform public._pricing_log_version_event(
    v_tbl, p_id, v_scope, (v_after ->> 'version')::integer,
    case when v_kind = 'owner_override' then 'owner_override_approved' else 'approved' end,
    'submitted',
    case when v_target_status = 'approved' then 'approved' else 'approved' end,
    v_uid, v_kind, coalesce(v_reason, nullif(btrim(coalesce(p_note, '')), '')),
    p_effective_from, v_tz, v_after
  );

  if v_target_status in ('scheduled', 'active') then
    perform public._pricing_log_version_event(
      v_tbl, p_id, v_scope, (v_after ->> 'version')::integer,
      case when v_target_status = 'scheduled' then 'scheduled' else 'activated' end,
      'approved', v_target_status, v_uid, v_kind, null,
      (v_after ->> 'effective_from')::timestamptz, v_tz, v_after
    );
  end if;

  perform public.write_audit(
    case when v_kind = 'owner_override' then 'pricing_version.override_approval' else 'pricing_version.approved' end,
    v_tbl, p_id::text,
    jsonb_build_object(
      'version', (v_after ->> 'version')::integer,
      'status', v_target_status,
      'approval_kind', v_kind,
      'superseded_id', v_superseded_id,
      'effective_from', v_after ->> 'effective_from',
      'effective_timezone', v_tz,
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'id', p_id,
    'version', (v_after ->> 'version')::integer,
    'status', v_target_status,
    'approval_kind', v_kind,
    'superseded_id', v_superseded_id,
    'effective_from', v_after ->> 'effective_from',
    'effective_timezone', v_tz
  );
end $$;

revoke all on function public.pricing_approve_version(text, uuid, text, timestamptz, text, boolean, boolean, text) from public, anon;
grant execute on function public.pricing_approve_version(text, uuid, text, timestamptz, text, boolean, boolean, text) to authenticated, service_role;

create or replace function public.pricing_reject_version(
  p_table text,
  p_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_cur jsonb;
  v_after jsonb;
begin
  if not public.pricing_can('approve') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'REASON_REQUIRED: reject reason is required';
  end if;

  execute format('select to_jsonb(r) from public.%I r where id = $1 for update', v_tbl)
    into v_cur using p_id;
  if v_cur is null then
    raise exception 'NOT_FOUND';
  end if;
  if (v_cur ->> 'status') <> 'submitted' then
    raise exception 'PRICING_BAD_STATUS: only submitted versions can be rejected (got %)', v_cur ->> 'status';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      'update public.%I set status = ''rejected'', reject_reason = $1, updated_at = now() where id = $2 returning to_jsonb(%I)',
      v_tbl, v_tbl
    ) into v_after using v_reason, p_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  perform public._pricing_log_version_event(
    v_tbl, p_id, v_after ->> 'scope_key', (v_after ->> 'version')::integer,
    'rejected', 'submitted', 'rejected', v_uid, null, v_reason, null, null, v_after
  );
  perform public.write_audit(
    'pricing_version.rejected', v_tbl, p_id::text,
    jsonb_build_object('version', (v_after ->> 'version')::integer, 'reason', v_reason)
  );

  return jsonb_build_object('id', p_id, 'status', 'rejected', 'version', (v_after ->> 'version')::integer);
end $$;

revoke all on function public.pricing_reject_version(text, uuid, text) from public, anon;
grant execute on function public.pricing_reject_version(text, uuid, text) to authenticated, service_role;

create or replace function public.pricing_withdraw_version(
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
  v_cur jsonb;
  v_after jsonb;
begin
  if not public.pricing_can('propose') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();

  execute format('select to_jsonb(r) from public.%I r where id = $1 for update', v_tbl)
    into v_cur using p_id;
  if v_cur is null then
    raise exception 'NOT_FOUND';
  end if;
  if (v_cur ->> 'status') not in ('draft', 'submitted') then
    raise exception 'PRICING_BAD_STATUS: only draft or submitted versions can be withdrawn';
  end if;
  if v_uid is not null and (v_cur ->> 'proposed_by')::uuid <> v_uid then
    raise exception 'NOT_YOURS: only the proposer can withdraw this version';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      'update public.%I set status = ''withdrawn'', note = coalesce(note || E''\n'', '''') || ''Withdrawn'' || coalesce('': '' || $1, ''''), updated_at = now() where id = $2 returning to_jsonb(%I)',
      v_tbl, v_tbl
    ) into v_after using nullif(btrim(coalesce(p_reason, '')), ''), p_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  perform public._pricing_log_version_event(
    v_tbl, p_id, v_after ->> 'scope_key', (v_after ->> 'version')::integer,
    'withdrawn', v_cur ->> 'status', 'withdrawn', v_uid, null, nullif(btrim(coalesce(p_reason, '')), ''),
    null, null, v_after
  );
  perform public.write_audit(
    'pricing_version.withdrawn', v_tbl, p_id::text,
    jsonb_build_object('version', (v_after ->> 'version')::integer, 'reason', nullif(btrim(coalesce(p_reason, '')), ''))
  );

  return jsonb_build_object('id', p_id, 'status', 'withdrawn', 'version', (v_after ->> 'version')::integer);
end $$;

revoke all on function public.pricing_withdraw_version(text, uuid, text) from public, anon;
grant execute on function public.pricing_withdraw_version(text, uuid, text) to authenticated, service_role;

create or replace function public.pricing_schedule_version(
  p_table text,
  p_id uuid,
  p_effective_from timestamptz,
  p_effective_timezone text default 'UTC',
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_tz text := coalesce(nullif(btrim(coalesce(p_effective_timezone, '')), ''), 'UTC');
  v_cur jsonb;
  v_after jsonb;
begin
  if not public.pricing_can('approve') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if p_effective_from is null or p_effective_from <= now() then
    raise exception 'INVALID_SCHEDULE: effective_from must be in the future';
  end if;
  if not exists (select 1 from pg_timezone_names where name = v_tz) then
    raise exception 'INVALID_TIMEZONE: unknown timezone %', v_tz;
  end if;

  execute format('select to_jsonb(r) from public.%I r where id = $1 for update', v_tbl)
    into v_cur using p_id;
  if v_cur is null then
    raise exception 'NOT_FOUND';
  end if;
  if (v_cur ->> 'status') not in ('approved', 'scheduled') then
    raise exception 'PRICING_BAD_STATUS: only approved or scheduled versions can be scheduled (got %)', v_cur ->> 'status';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      'update public.%I set status = ''scheduled'', effective_from = $1, effective_timezone = $2, note = coalesce($3, note), updated_at = now() where id = $4 returning to_jsonb(%I)',
      v_tbl, v_tbl
    ) into v_after using p_effective_from, v_tz, nullif(btrim(coalesce(p_note, '')), ''), p_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  perform public._pricing_log_version_event(
    v_tbl, p_id, v_after ->> 'scope_key', (v_after ->> 'version')::integer,
    'scheduled', v_cur ->> 'status', 'scheduled', v_uid, v_after ->> 'approval_kind',
    nullif(btrim(coalesce(p_note, '')), ''), p_effective_from, v_tz, v_after
  );
  perform public.write_audit(
    'pricing_version.scheduled', v_tbl, p_id::text,
    jsonb_build_object('version', (v_after ->> 'version')::integer, 'effective_from', p_effective_from, 'effective_timezone', v_tz)
  );

  return jsonb_build_object(
    'id', p_id,
    'status', 'scheduled',
    'version', (v_after ->> 'version')::integer,
    'effective_from', p_effective_from,
    'effective_timezone', v_tz
  );
end $$;

revoke all on function public.pricing_schedule_version(text, uuid, timestamptz, text, text) from public, anon;
grant execute on function public.pricing_schedule_version(text, uuid, timestamptz, text, text) to authenticated, service_role;

create or replace function public.pricing_cancel_version(
  p_table text,
  p_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_cur jsonb;
  v_after jsonb;
begin
  if not public.pricing_can('approve') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'REASON_REQUIRED';
  end if;

  execute format('select to_jsonb(r) from public.%I r where id = $1 for update', v_tbl)
    into v_cur using p_id;
  if v_cur is null then
    raise exception 'NOT_FOUND';
  end if;
  if (v_cur ->> 'status') not in ('draft', 'submitted', 'approved', 'scheduled') then
    raise exception 'PRICING_BAD_STATUS: only pre-active versions can be cancelled (got %)', v_cur ->> 'status';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      'update public.%I set status = ''cancelled'', reject_reason = $1, updated_at = now() where id = $2 returning to_jsonb(%I)',
      v_tbl, v_tbl
    ) into v_after using v_reason, p_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  perform public._pricing_log_version_event(
    v_tbl, p_id, v_after ->> 'scope_key', (v_after ->> 'version')::integer,
    'cancelled', v_cur ->> 'status', 'cancelled', v_uid, null, v_reason, null, null, v_after
  );
  perform public.write_audit(
    'pricing_version.cancelled', v_tbl, p_id::text,
    jsonb_build_object('version', (v_after ->> 'version')::integer, 'reason', v_reason)
  );

  return jsonb_build_object('id', p_id, 'status', 'cancelled', 'version', (v_after ->> 'version')::integer);
end $$;

revoke all on function public.pricing_cancel_version(text, uuid, text) from public, anon;
grant execute on function public.pricing_cancel_version(text, uuid, text) to authenticated, service_role;

create or replace function public.pricing_activate_version(
  p_table text,
  p_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_cur jsonb;
  v_after jsonb;
  v_scope text;
  v_superseded_id uuid;
  v_superseded_ver integer;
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
  if (v_cur ->> 'status') not in ('approved', 'scheduled') then
    raise exception 'PRICING_BAD_STATUS: only approved or scheduled versions can be activated (got %)', v_cur ->> 'status';
  end if;
  if (v_cur ->> 'status') = 'scheduled' and (v_cur ->> 'effective_from')::timestamptz > now() then
    raise exception 'SCHEDULED_IN_FUTURE: scheduled for %', v_cur ->> 'effective_from';
  end if;

  v_scope := v_cur ->> 'scope_key';

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      'update public.%I set status = ''superseded'', superseded_at = now(), updated_at = now() where scope_key = $1 and status = ''active'' returning id, version',
      v_tbl
    ) into v_superseded_id, v_superseded_ver using v_scope;

    execute format(
      'update public.%I set status = ''active'', effective_from = coalesce(effective_from, now()), supersedes_version_id = coalesce($1, supersedes_version_id), note = coalesce($2, note), updated_at = now() where id = $3 returning to_jsonb(%I)',
      v_tbl, v_tbl
    ) into v_after using v_superseded_id, nullif(btrim(coalesce(p_note, '')), ''), p_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  if v_superseded_id is not null then
    perform public._pricing_log_version_event(
      v_tbl, v_superseded_id, v_scope, v_superseded_ver,
      'superseded', 'active', 'superseded', v_uid, v_after ->> 'approval_kind',
      format('Superseded by v%s', v_after ->> 'version'), now(), v_after ->> 'effective_timezone', null
    );
  end if;

  perform public._pricing_log_version_event(
    v_tbl, p_id, v_scope, (v_after ->> 'version')::integer,
    'activated', v_cur ->> 'status', 'active', v_uid, v_after ->> 'approval_kind',
    nullif(btrim(coalesce(p_note, '')), ''), (v_after ->> 'effective_from')::timestamptz, v_after ->> 'effective_timezone', v_after
  );
  perform public.write_audit(
    'pricing_version.activated', v_tbl, p_id::text,
    jsonb_build_object('version', (v_after ->> 'version')::integer, 'superseded_id', v_superseded_id, 'scope_key', v_scope)
  );

  return jsonb_build_object(
    'activated_id', p_id,
    'superseded_id', v_superseded_id,
    'version', (v_after ->> 'version')::integer,
    'status', 'active'
  );
end $$;

revoke all on function public.pricing_activate_version(text, uuid, text) from public, anon;
grant execute on function public.pricing_activate_version(text, uuid, text) to authenticated, service_role;

-- Scheduled activation job (service_role only).
-- p_as_of allows deterministic simulation in service_role tests without sleeping.
create or replace function public.pricing_activate_scheduled_versions(
  p_as_of timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_as_of timestamptz := coalesce(p_as_of, now());
  v_tbl text;
  v_rec record;
  v_superseded_id uuid;
  v_superseded_ver integer;
  v_activated jsonb := '[]'::jsonb;
  v_count integer := 0;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') <> 'service_role' then
    raise exception 'FORBIDDEN: scheduled activation job is service_role only';
  end if;

  for v_tbl in
    select gt.table_name
      from public.pricing_governed_tables gt
     order by gt.table_name
  loop
    if to_regclass(format('public.%I', v_tbl)) is null then
      continue;
    end if;

    perform set_config('octopus.allow_pricing_version_transition', 'true', true);
    begin
      for v_rec in execute format(
        'select distinct on (scope_key) id, scope_key, version, effective_from, effective_timezone, approval_kind '
        'from public.%I '
        'where status = ''scheduled'' and effective_from <= $1 '
        'order by scope_key, effective_from desc, version desc',
        v_tbl
      ) using v_as_of loop
        v_superseded_id := null;
        v_superseded_ver := null;

        execute format(
          'update public.%I set status = ''superseded'', superseded_at = $1, updated_at = now() where scope_key = $2 and status = ''active'' returning id, version',
          v_tbl
        ) into v_superseded_id, v_superseded_ver using v_as_of, v_rec.scope_key;

        execute format(
          'update public.%I set status = ''active'', supersedes_version_id = coalesce($1, supersedes_version_id), updated_at = now() where id = $2',
          v_tbl
        ) using v_superseded_id, v_rec.id;

        if v_superseded_id is not null then
          perform public._pricing_log_version_event(
            v_tbl, v_superseded_id, v_rec.scope_key, v_superseded_ver,
            'superseded', 'active', 'superseded', null, v_rec.approval_kind,
            format('Scheduled activation of v%s', v_rec.version), v_as_of, v_rec.effective_timezone, null
          );
        end if;

        perform public._pricing_log_version_event(
          v_tbl, v_rec.id, v_rec.scope_key, v_rec.version,
          'activated', 'scheduled', 'active', null, v_rec.approval_kind,
          'Scheduled activation job', v_rec.effective_from, v_rec.effective_timezone, null
        );
        perform public.write_audit(
          'pricing_version.scheduled_activated', v_tbl, v_rec.id::text,
          jsonb_build_object('version', v_rec.version, 'superseded_id', v_superseded_id, 'effective_from', v_rec.effective_from)
        );

        v_activated := v_activated || jsonb_build_array(jsonb_build_object('table', v_tbl, 'id', v_rec.id, 'version', v_rec.version, 'superseded_id', v_superseded_id));
        v_count := v_count + 1;
      end loop;
    exception when others then
      perform set_config('octopus.allow_pricing_version_transition', '', true);
      raise;
    end;
    perform set_config('octopus.allow_pricing_version_transition', '', true);
  end loop;

  return jsonb_build_object('as_of', v_as_of, 'activated_count', v_count, 'activated', v_activated);
end $$;

revoke all on function public.pricing_activate_scheduled_versions(timestamptz) from public, anon, authenticated;
grant execute on function public.pricing_activate_scheduled_versions(timestamptz) to service_role;

create or replace function public.pricing_publish_version(
  p_table text,
  p_id uuid,
  p_published boolean,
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
  v_cur jsonb;
  v_after jsonb;
begin
  if not public.pricing_can('publish') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();

  execute format('select to_jsonb(r) from public.%I r where id = $1 for update', v_tbl)
    into v_cur using p_id;
  if v_cur is null then
    raise exception 'NOT_FOUND';
  end if;
  if (v_cur ->> 'status') in ('draft', 'rejected', 'withdrawn', 'cancelled', 'superseded') then
    raise exception 'INVALID_STATUS_FOR_PUBLISH: cannot toggle publication in status %', v_cur ->> 'status';
  end if;
  if coalesce(p_published, false) and (v_cur ->> 'rate_status') = 'INTERNAL_COST' then
    raise exception 'INTERNAL_COST_UNPUBLISHABLE: INTERNAL_COST versions can never be published';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      'update public.%I set published = $1, published_by = case when $1 then $2 else null end, published_at = case when $1 then now() else null end, updated_at = now() where id = $3 returning to_jsonb(%I)',
      v_tbl, v_tbl
    ) into v_after using coalesce(p_published, false), v_uid, p_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  perform public._pricing_log_version_event(
    v_tbl, p_id, v_after ->> 'scope_key', (v_after ->> 'version')::integer,
    case when coalesce(p_published, false) then 'published' else 'unpublished' end,
    v_cur ->> 'status', v_after ->> 'status', v_uid, v_after ->> 'approval_kind',
    nullif(btrim(coalesce(p_reason, '')), ''), null, null, null
  );
  perform public.write_audit(
    case when coalesce(p_published, false) then 'pricing_version.published' else 'pricing_version.unpublished' end,
    v_tbl, p_id::text,
    jsonb_build_object('version', (v_after ->> 'version')::integer, 'published', coalesce(p_published, false), 'reason', nullif(btrim(coalesce(p_reason, '')), ''))
  );

  return jsonb_build_object('id', p_id, 'version', (v_after ->> 'version')::integer, 'published', coalesce(p_published, false));
end $$;

revoke all on function public.pricing_publish_version(text, uuid, boolean, text) from public, anon;
grant execute on function public.pricing_publish_version(text, uuid, boolean, text) to authenticated, service_role;

-- Rollback creates a NEW superseding version restoring target values; NEVER edits historical target row.
create or replace function public.pricing_rollback_to_version(
  p_table text,
  p_target_version_id uuid,
  p_reason text,
  p_effective_from timestamptz default null,
  p_effective_timezone text default 'UTC',
  p_owner_override boolean default false,
  p_override_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_tz text := coalesce(nullif(btrim(coalesce(p_effective_timezone, '')), ''), 'UTC');
  v_target jsonb;
  v_scope text;
  v_ver integer;
  v_new_id uuid;
  v_new_status text;
  v_kind text;
  v_ov_reason text;
  v_superseded_id uuid;
  v_superseded_ver integer;
  v_protected text[] := array[
    'id','scope_key','version','status','published','effective_from','effective_timezone',
    'superseded_at','supersedes_version_id','rollback_of_version_id','note','reject_reason',
    'proposed_by','submitted_by','submitted_at','approved_by','approved_at',
    'approval_kind','override_reason','published_by','published_at','created_at','updated_at'
  ];
  v_col text;
  v_payload jsonb := '{}'::jsonb;
  v_after jsonb;
begin
  if not public.pricing_can('approve') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_uid is null then
    raise exception 'ACTOR_REQUIRED: authenticated approver required';
  end if;
  if v_reason is null or length(v_reason) < 10 then
    raise exception 'REASON_REQUIRED: rollback reason must be at least 10 characters';
  end if;
  if not exists (select 1 from pg_timezone_names where name = v_tz) then
    raise exception 'INVALID_TIMEZONE: unknown timezone %', v_tz;
  end if;

  execute format('select to_jsonb(r) from public.%I r where id = $1', v_tbl)
    into v_target using p_target_version_id;
  if v_target is null then
    raise exception 'NOT_FOUND';
  end if;
  if (v_target ->> 'status') = 'active' then
    raise exception 'ALREADY_ACTIVE: target version is already active';
  end if;
  if (v_target ->> 'status') <> 'superseded' or (v_target ->> 'approved_by') is null then
    raise exception 'INVALID_ROLLBACK_TARGET: can only roll back to a previously approved superseded version (got %)', v_target ->> 'status';
  end if;

  v_scope := v_target ->> 'scope_key';
  v_kind := case when coalesce(p_owner_override, false) and public.is_admin() then 'owner_override' else 'rollback_restore' end;
  v_ov_reason := coalesce(nullif(btrim(coalesce(p_override_reason, '')), ''), v_reason);
  if length(v_ov_reason) < 10 then
    raise exception 'REASON_REQUIRED: override/rollback reason must be at least 10 characters';
  end if;

  if p_effective_from is not null and p_effective_from > now() then
    v_new_status := 'scheduled';
  else
    v_new_status := 'active';
  end if;

  for v_col in
    select c.column_name
      from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_tbl
       and not (c.column_name = any(v_protected))
  loop
    v_payload := v_payload || jsonb_build_object(v_col, v_target -> v_col);
  end loop;

  execute format('select coalesce(max(version), 0) + 1 from public.%I where scope_key = $1', v_tbl)
    into v_ver using v_scope;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    execute format(
      'insert into public.%I (scope_key, version, status, published, rollback_of_version_id, note, proposed_by) '
      'values ($1, $2, ''draft'', false, $3, $4, $5) returning id',
      v_tbl
    ) into v_new_id using
      v_scope,
      v_ver,
      p_target_version_id,
      format('Rollback to v%s: %s', v_target ->> 'version', v_reason),
      v_uid;

    perform public._pricing_apply_payload(v_tbl, v_new_id, v_payload);

    execute format(
      'update public.%I set status = ''submitted'', submitted_by = $1, submitted_at = now(), updated_at = now() where id = $2',
      v_tbl
    ) using v_uid, v_new_id;

    if v_new_status = 'active' then
      execute format(
        'update public.%I set status = ''superseded'', superseded_at = now(), updated_at = now() where scope_key = $1 and status = ''active'' returning id, version',
        v_tbl
      ) into v_superseded_id, v_superseded_ver using v_scope;
    end if;

    execute format(
      'update public.%I set status = $1, published = $2, effective_from = $3, effective_timezone = $4, supersedes_version_id = $5, approved_by = $6, approved_at = now(), approval_kind = $7, override_reason = $8, published_by = case when $2 then $6 else null end, published_at = case when $2 then now() else null end, updated_at = now() where id = $9 returning to_jsonb(%I)',
      v_tbl, v_tbl
    ) into v_after using
      v_new_status,
      coalesce((v_target ->> 'published')::boolean, false),
      case when v_new_status = 'active' then now() else p_effective_from end,
      v_tz,
      v_superseded_id,
      v_uid,
      v_kind,
      v_ov_reason,
      v_new_id;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  if v_superseded_id is not null then
    perform public._pricing_log_version_event(
      v_tbl, v_superseded_id, v_scope, v_superseded_ver,
      'superseded', 'active', 'superseded', v_uid, v_kind,
      format('Superseded by rollback v%s (restoring v%s)', v_ver, v_target ->> 'version'), now(), v_tz, null
    );
  end if;

  perform public._pricing_log_version_event(
    v_tbl, v_new_id, v_scope, v_ver,
    'rolled_back', null, v_new_status, v_uid, v_kind,
    v_reason, (v_after ->> 'effective_from')::timestamptz, v_tz, v_after
  );
  perform public.write_audit(
    'pricing_version.rolled_back', v_tbl, v_new_id::text,
    jsonb_build_object(
      'new_version', v_ver,
      'restored_from_id', p_target_version_id,
      'restored_from_version', (v_target ->> 'version')::integer,
      'superseded_id', v_superseded_id,
      'status', v_new_status,
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'new_version_id', v_new_id,
    'new_version', v_ver,
    'restored_from_version_id', p_target_version_id,
    'restored_from_version', (v_target ->> 'version')::integer,
    'superseded_version_id', v_superseded_id,
    'status', v_new_status
  );
end $$;

revoke all on function public.pricing_rollback_to_version(text, uuid, text, timestamptz, text, boolean, text) from public, anon;
grant execute on function public.pricing_rollback_to_version(text, uuid, text, timestamptz, text, boolean, text) to authenticated, service_role;

create or replace function public.pricing_diff_versions(
  p_table text,
  p_from_id uuid,
  p_to_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_inspect_whitelist(p_table);
  v_a jsonb;
  v_b jsonb;
  v_ignore text[] := array[
    'id','version','created_at','updated_at','proposed_by','submitted_by','submitted_at',
    'approved_by','approved_at','published_by','published_at','superseded_at',
    'supersedes_version_id','rollback_of_version_id','approval_kind','override_reason','reject_reason'
  ];
  v_col text;
  v_changes jsonb := '[]'::jsonb;
begin
  if not public.pricing_can('view') then
    raise exception 'FORBIDDEN';
  end if;

  execute format('select to_jsonb(r) from public.%I r where id = $1', v_tbl) into v_a using p_from_id;
  execute format('select to_jsonb(r) from public.%I r where id = $1', v_tbl) into v_b using p_to_id;
  if v_a is null or v_b is null then
    raise exception 'NOT_FOUND';
  end if;

  for v_col in
    select c.column_name
      from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = v_tbl
       and not (c.column_name = any(v_ignore))
     order by c.ordinal_position
  loop
    if (v_a -> v_col) is distinct from (v_b -> v_col) then
      v_changes := v_changes || jsonb_build_array(
        jsonb_build_object('field', v_col, 'from', v_a -> v_col, 'to', v_b -> v_col)
      );
    end if;
  end loop;

  return jsonb_build_object(
    'table', v_tbl,
    'from_id', p_from_id,
    'from_version', (v_a ->> 'version')::integer,
    'to_id', p_to_id,
    'to_version', (v_b ->> 'version')::integer,
    'change_count', jsonb_array_length(v_changes),
    'changes', v_changes
  );
end $$;

revoke all on function public.pricing_diff_versions(text, uuid, uuid) from public, anon;
grant execute on function public.pricing_diff_versions(text, uuid, uuid) to authenticated, service_role;

-- Impact list: returns counts + affected IDs ONLY (zero commercial values).
create or replace function public.pricing_version_impact(
  p_table text,
  p_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_inspect_whitelist(p_table);
  v_row jsonb;
  v_product_ids uuid[] := '{}';
  v_ds_product_ids uuid[] := '{}';
  v_route_ids uuid[] := '{}';
  v_plan_codes text[] := '{}';
  v_open_quote_ids uuid[] := '{}';
  v_tk_quote_ids uuid[] := '{}';
  v_wh_client_org_ids uuid[] := '{}';
  v_sub_ids uuid[] := '{}';
  v_frozen_quote_ids uuid[] := '{}';
begin
  if not public.pricing_can('view') then
    raise exception 'FORBIDDEN';
  end if;

  execute format('select to_jsonb(r) from public.%I r where id = $1', v_tbl) into v_row using p_id;
  if v_row is null then
    raise exception 'NOT_FOUND';
  end if;

  select coalesce(array_agg(id order by id), '{}') into v_product_ids
    from public.products where status::text = 'live';
  select coalesce(array_agg(id order by id), '{}') into v_ds_product_ids
    from public.dropship_products where status::text = 'active';
  select coalesce(array_agg(id order by id), '{}') into v_route_ids
    from public.shipping_rate_cards where active = true;
  select coalesce(array_agg(code order by code), '{}') into v_plan_codes
    from (
      select code from public.wh_rate_plans
      union
      select code from public.dropship_plans where active = true
      union
      select code from public.saas_plans where active = true
    ) p;
  select coalesce(array_agg(id order by id), '{}') into v_open_quote_ids
    from public.quotes where status::text in ('draft', 'sent', 'viewed');
  select coalesce(array_agg(id order by id), '{}') into v_tk_quote_ids
    from public.tk_client_quotes where status::text in ('draft', 'sent', 'viewed', 'pending');
  select coalesce(array_agg(org_id order by org_id), '{}') into v_wh_client_org_ids
    from public.wh_clients where status::text = 'active';
  select coalesce(array_agg(id order by id), '{}') into v_sub_ids
    from public.saas_subscriptions where status::text = 'active';
  select coalesce(array_agg(target_id order by frozen_at), '{}') into v_frozen_quote_ids
    from public.pricing_quote_freezes
   where commercial_rule_version_id = p_id or p_id = any(rate_version_ids);

  return jsonb_build_object(
    'table', v_tbl,
    'version_id', p_id,
    'scope_key', v_row ->> 'scope_key',
    'counts', jsonb_build_object(
      'products', cardinality(v_product_ids),
      'dropship_products', cardinality(v_ds_product_ids),
      'routes', cardinality(v_route_ids),
      'plans', cardinality(v_plan_codes),
      'open_quotes', cardinality(v_open_quote_ids) + cardinality(v_tk_quote_ids),
      'wh_clients', cardinality(v_wh_client_org_ids),
      'subscriptions', cardinality(v_sub_ids),
      'frozen_quotes_unaffected', cardinality(v_frozen_quote_ids)
    ),
    'affected_ids', jsonb_build_object(
      'product_ids', v_product_ids,
      'dropship_product_ids', v_ds_product_ids,
      'route_ids', v_route_ids,
      'plan_codes', v_plan_codes,
      'open_quote_ids', v_open_quote_ids || v_tk_quote_ids,
      'wh_client_org_ids', v_wh_client_org_ids,
      'subscription_ids', v_sub_ids,
      'frozen_quote_ids', v_frozen_quote_ids
    )
  );
end $$;

revoke all on function public.pricing_version_impact(text, uuid) from public, anon;
grant execute on function public.pricing_version_impact(text, uuid) to authenticated, service_role;

create or replace function public.pricing_list_versions(
  p_table text default 'commercial_rule_versions',
  p_scope_key text default null,
  p_status text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_inspect_whitelist(p_table);
  v_has_scope boolean;
  v_sql text;
  v_rows jsonb;
begin
  if not public.pricing_can('view') then
    raise exception 'FORBIDDEN';
  end if;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = v_tbl and column_name = 'scope_key'
  ) into v_has_scope;

  v_sql := format('select coalesce(jsonb_agg(to_jsonb(r) order by r.version desc, r.created_at desc), ''[]''::jsonb) from public.%I r where ($2 is null or r.status::text = $2)', v_tbl);
  if v_has_scope then
    v_sql := v_sql || ' and ($1 is null or r.scope_key = $1)';
  else
    v_sql := v_sql || ' and ($1 is null or true)';
  end if;

  execute v_sql into v_rows using nullif(btrim(coalesce(p_scope_key, '')), ''), nullif(btrim(coalesce(p_status, '')), '');
  return v_rows;
end $$;

revoke all on function public.pricing_list_versions(text, text, text) from public, anon;
grant execute on function public.pricing_list_versions(text, text, text) to authenticated, service_role;

create or replace function public.pricing_export_versions(
  p_table text default 'commercial_rule_versions',
  p_format text default 'csv',
  p_scope_key text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_inspect_whitelist(p_table);
  v_fmt text := lower(btrim(coalesce(p_format, 'csv')));
  v_rows jsonb;
  v_cols text[];
  v_header text;
  v_lines text[] := '{}';
  v_item jsonb;
  v_cells text[];
  v_col text;
begin
  if not public.pricing_can('export') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_fmt not in ('csv', 'json') then
    raise exception 'INVALID_FORMAT: expected csv or json';
  end if;

  v_rows := public.pricing_list_versions(v_tbl, p_scope_key, null);

  perform public.write_audit(
    'pricing_version.exported', v_tbl, coalesce(p_scope_key, 'all'),
    jsonb_build_object('format', v_fmt, 'row_count', jsonb_array_length(v_rows))
  );

  if v_fmt = 'json' then
    return v_rows::text;
  end if;

  select array_agg(c.column_name order by c.ordinal_position)
    into v_cols
    from information_schema.columns c
   where c.table_schema = 'public'
     and c.table_name = v_tbl;

  select string_agg(public.pricing_sanitise_csv_cell(x), ',') into v_header from unnest(v_cols) x;
  v_lines := array_append(v_lines, v_header);

  for v_item in select value from jsonb_array_elements(v_rows) loop
    v_cells := '{}';
    foreach v_col in array v_cols loop
      v_cells := array_append(v_cells, public.pricing_sanitise_csv_cell(v_item ->> v_col));
    end loop;
    v_lines := array_append(v_lines, array_to_string(v_cells, ','));
  end loop;

  return array_to_string(v_lines, E'\n');
end $$;

revoke all on function public.pricing_export_versions(text, text, text) from public, anon;
grant execute on function public.pricing_export_versions(text, text, text) to authenticated, service_role;
