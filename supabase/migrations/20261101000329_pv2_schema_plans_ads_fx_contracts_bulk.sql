-- 329 · Pricing v2 (W2 PV2-Schema): Unified Subscription Plans (47/53), Advertising,
-- FX & Processor Cost (INTERNAL_COST), Partner Commissions, Internal Charge Rules,
-- Customer Contracts, Promotions, Min/Max Bounds, Bulk Draft Import RPC,
-- Customer-Safe Projection Views/RPCs, and Readiness Registry Sources.
--
-- Reversible: docs/pricing-v2/wip/20261101000329_pv2_schema_plans_ads_fx_contracts_bulk.down.sql
-- Rule 5: zero existing RLS policies modified.
-- Migration-278 & 321: explicit REVOKE/GRANT on every function.
-- Commercial-Value Rule: ZERO commercial values seeded; all value columns nullable with CHECK >= 0.

-- ───────────────────────── 1. Unified Subscription Plans (47 + 53) ─────────────────────────
create table public.subscription_plans (
  code text primary key check (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  service_scope text not null check (service_scope in ('platform','dropship','sourcing','warehouse','brand','turnkey','all')),
  name text not null check (btrim(name) <> ''),
  description text null,
  sort_order integer not null default 0,
  active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.subscription_plans enable row level security;
revoke all on table public.subscription_plans from public, anon;
grant select on table public.subscription_plans to authenticated;
create policy subscription_plans_staff_read on public.subscription_plans
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create table public.subscription_plan_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_month' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.subscription_plan_versions(id),
  rollback_of_version_id uuid null references public.subscription_plan_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Scopes
  plan_code text null references public.subscription_plans(code) on update cascade on delete restrict,
  service_scope text null check (service_scope is null or service_scope in ('platform','dropship','sourcing','warehouse','brand','turnkey','all')),
  billing_interval text null check (billing_interval is null or billing_interval in ('monthly','annual')),
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),

  -- Price & discount cols (all nullable, CHECK >= 0)
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  annual_amount_minor bigint null check (annual_amount_minor is null or annual_amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),

  -- Plan Limits (all nullable, CHECK >= 0)
  seats_limit integer null check (seats_limit is null or seats_limit >= 0),
  stores_limit integer null check (stores_limit is null or stores_limit >= 0),
  live_products_limit integer null check (live_products_limit is null or live_products_limit >= 0),
  imports_month_limit integer null check (imports_month_limit is null or imports_month_limit >= 0),
  orders_month_limit integer null check (orders_month_limit is null or orders_month_limit >= 0),
  ai_usage_limit integer null check (ai_usage_limit is null or ai_usage_limit >= 0),
  rfq_allowance_count integer null check (rfq_allowance_count is null or rfq_allowance_count >= 0),
  rfq_allowance_reset_period text null check (rfq_allowance_reset_period is null or rfq_allowance_reset_period in ('none','daily','weekly','monthly','quarterly','annual','lifetime')),
  trial_days integer null check (trial_days is null or trial_days >= 0),

  -- Overages (all nullable, CHECK >= 0)
  overage_seat_minor bigint null check (overage_seat_minor is null or overage_seat_minor >= 0),
  overage_store_minor bigint null check (overage_store_minor is null or overage_store_minor >= 0),
  overage_import_minor bigint null check (overage_import_minor is null or overage_import_minor >= 0),
  overage_order_minor bigint null check (overage_order_minor is null or overage_order_minor >= 0),
  overage_ai_unit_minor bigint null check (overage_ai_unit_minor is null or overage_ai_unit_minor >= 0),
  overage_rfq_minor bigint null check (overage_rfq_minor is null or overage_rfq_minor >= 0),
  features text[] not null default '{}',

  constraint subscription_plan_versions_scope_ver_uniq unique (scope_key, version),
  constraint subscription_plan_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint subscription_plan_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint subscription_plan_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint subscription_plan_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint subscription_plan_versions_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(amount_minor, annual_amount_minor, overage_seat_minor, overage_store_minor, overage_import_minor, overage_order_minor, overage_ai_unit_minor, overage_rfq_minor)
        when rate_status in ('FIXED','USAGE') then coalesce(amount_minor, annual_amount_minor)
        else amount_minor
      end,
      rate_bp,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index subscription_plan_versions_one_active_idx on public.subscription_plan_versions (scope_key) where status = 'active';
create index subscription_plan_versions_scheduled_idx on public.subscription_plan_versions (effective_from) where status = 'scheduled';

alter table public.subscription_plan_versions enable row level security;
revoke all on table public.subscription_plan_versions from public, anon;
grant select on table public.subscription_plan_versions to authenticated;
create policy subscription_plan_versions_staff_read on public.subscription_plan_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_subscription_plan_versions
  before update or delete on public.subscription_plan_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('subscription_plan_versions', 'subscriptions')
on conflict (table_name) do nothing;

-- Unified structural subscriptions & per-org overrides (47 + 53)
create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  plan_code text not null references public.subscription_plans(code) on update cascade on delete restrict,
  plan_version_id uuid null references public.subscription_plan_versions(id) on delete set null,
  billing_interval text not null check (billing_interval in ('monthly','annual')),
  status text not null default 'pending' check (status in ('pending','trialing','active','grace','paused','cancelled','expired')),
  payment_option text null check (payment_option is null or payment_option in ('pay_now','payment_protection','pay_later')),
  current_period_start timestamptz null,
  current_period_end timestamptz null,
  trial_started_at timestamptz null,
  trial_ends_at timestamptz null,
  cancel_at_period_end boolean not null default false,
  cancelled_at timestamptz null,
  idempotency_key text null,
  created_by uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint subscriptions_period_window check (current_period_end is null or current_period_start is null or current_period_end > current_period_start)
);

create unique index subscriptions_org_idemp_idx on public.subscriptions (org_id, idempotency_key) where idempotency_key is not null;

alter table public.subscriptions enable row level security;
revoke all on table public.subscriptions from public, anon, authenticated;
grant select (
  id, org_id, plan_code, plan_version_id, billing_interval, status, payment_option,
  current_period_start, current_period_end, trial_started_at, trial_ends_at,
  cancel_at_period_end, cancelled_at, created_at, updated_at
) on public.subscriptions to authenticated;
create policy subscriptions_staff_read on public.subscriptions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create table public.subscription_overrides (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  plan_code text null references public.subscription_plans(code) on update cascade on delete restrict,
  custom_amount_minor bigint null check (custom_amount_minor is null or custom_amount_minor >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  seats_limit integer null check (seats_limit is null or seats_limit >= 0),
  stores_limit integer null check (stores_limit is null or stores_limit >= 0),
  imports_month_limit integer null check (imports_month_limit is null or imports_month_limit >= 0),
  ai_usage_limit integer null check (ai_usage_limit is null or ai_usage_limit >= 0),
  rfq_allowance_count integer null check (rfq_allowance_count is null or rfq_allowance_count >= 0),
  status text not null default 'draft' check (status in ('draft','submitted','approved','active','superseded','rejected','cancelled')),
  effective_from timestamptz null,
  effective_to timestamptz null,
  proposed_by uuid not null,
  approved_by uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint subscription_overrides_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint subscription_overrides_two_person check (approved_by is null or approved_by <> proposed_by)
);

alter table public.subscription_overrides enable row level security;
revoke all on table public.subscription_overrides from public, anon;
grant select on table public.subscription_overrides to authenticated;
create policy subscription_overrides_staff_read on public.subscription_overrides
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

-- ───────────────────────── 2. Advertising Placement Versions (52) ─────────────────────────
create table public.ad_placement_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_click' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.ad_placement_versions(id),
  rollback_of_version_id uuid null references public.ad_placement_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  placement_code text null references public.ad_placements(code) on update cascade on delete restrict,
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  min_cpc_minor bigint null check (min_cpc_minor is null or min_cpc_minor >= 0),
  max_cpc_minor bigint null check (max_cpc_minor is null or max_cpc_minor >= 0),
  min_daily_budget_minor bigint null check (min_daily_budget_minor is null or min_daily_budget_minor >= 0),
  max_daily_budget_minor bigint null check (max_daily_budget_minor is null or max_daily_budget_minor >= 0),
  min_total_budget_minor bigint null check (min_total_budget_minor is null or min_total_budget_minor >= 0),
  max_total_budget_minor bigint null check (max_total_budget_minor is null or max_total_budget_minor >= 0),

  constraint ad_placement_versions_scope_ver_uniq unique (scope_key, version),
  constraint ad_placement_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint ad_placement_versions_cpc_bounds check (max_cpc_minor is null or min_cpc_minor is null or max_cpc_minor >= min_cpc_minor),
  constraint ad_placement_versions_daily_bounds check (max_daily_budget_minor is null or min_daily_budget_minor is null or max_daily_budget_minor >= min_daily_budget_minor),
  constraint ad_placement_versions_total_bounds check (max_total_budget_minor is null or min_total_budget_minor is null or max_total_budget_minor >= min_total_budget_minor),
  constraint ad_placement_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint ad_placement_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint ad_placement_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint ad_placement_versions_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then
          coalesce(amount_minor, min_cpc_minor, max_cpc_minor, min_daily_budget_minor, max_daily_budget_minor, min_total_budget_minor, max_total_budget_minor)
        when rate_status in ('FIXED','USAGE') then coalesce(amount_minor, min_cpc_minor, min_daily_budget_minor)
        else amount_minor
      end,
      rate_bp,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index ad_placement_versions_one_active_idx on public.ad_placement_versions (scope_key) where status = 'active';
create index ad_placement_versions_scheduled_idx on public.ad_placement_versions (effective_from) where status = 'scheduled';

alter table public.ad_placement_versions enable row level security;
revoke all on table public.ad_placement_versions from public, anon;
grant select on table public.ad_placement_versions to authenticated;
create policy ad_placement_versions_staff_read on public.ad_placement_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_ad_placement_versions
  before update or delete on public.ad_placement_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('ad_placement_versions', 'advertising')
on conflict (table_name) do nothing;

alter table public.ad_campaigns
  add column if not exists pause_reason text null check (
    pause_reason is null or pause_reason in ('paused_budget','paused_wallet','paused_manual','paused_admin')
  );

grant select (pause_reason) on public.ad_campaigns to authenticated;

-- ───────────────────────── 3. FX, Processor Cost (INTERNAL_COST), Partner & Internal Transfer Rules (54, 57) ─────────────────────────
create table public.fx_rate_entries (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'fixed_flat' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'exact_intermediate' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.fx_rate_entries(id),
  rollback_of_version_id uuid null references public.fx_rate_entries(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  base_currency char(3) not null default 'USD' check (base_currency ~ '^[A-Z]{3}$'),
  quote_currency char(3) not null default 'USD' check (quote_currency ~ '^[A-Z]{3}$'),
  source_name text null check (source_name is null or source_name in ('ecb','central_bank_peg','manual','provider_feed','internal_treasury')),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  exchange_rate numeric(24,8) null check (exchange_rate is null or exchange_rate > 0),
  inverse_rate numeric(24,8) null check (inverse_rate is null or inverse_rate > 0),

  constraint fx_rate_entries_scope_ver_uniq unique (scope_key, version),
  constraint fx_rate_entries_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint fx_rate_entries_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint fx_rate_entries_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint fx_rate_entries_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint fx_rate_entries_shape check (
    (amount_minor is null or amount_minor >= 0)
    and (rate_bp is null or rate_bp >= 0)
    and (min_amount_minor is null or min_amount_minor >= 0)
    and (max_amount_minor is null or (max_amount_minor >= 0 and (min_amount_minor is null or max_amount_minor >= min_amount_minor)))
    and (rate_status not in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') or (amount_minor is null and rate_bp is null and min_amount_minor is null and max_amount_minor is null and exchange_rate is null and inverse_rate is null))
    and (rate_status not in ('FIXED','USAGE') or ((amount_minor is not null or exchange_rate is not null) and currency is not null))
    and (rate_status <> 'PERCENTAGE' or (rate_bp is not null and rate_bp >= 0))
    and (rate_status <> 'INTERNAL_COST' or coalesce(published, false) = false)
  )
);

create unique index fx_rate_entries_one_active_idx on public.fx_rate_entries (scope_key) where status = 'active';
create index fx_rate_entries_scheduled_idx on public.fx_rate_entries (effective_from) where status = 'scheduled';

alter table public.fx_rate_entries enable row level security;
revoke all on table public.fx_rate_entries from public, anon;
grant select on table public.fx_rate_entries to authenticated;
create policy fx_rate_entries_staff_read on public.fx_rate_entries
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_fx_rate_entries
  before update or delete on public.fx_rate_entries
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('fx_rate_entries', 'fx')
on conflict (table_name) do nothing;

-- Payment Processor & Bank Cost Rules (supports INTERNAL_COST: physically unpublishable)
create table public.processor_cost_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_transaction' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null default 'exp:processor_fees' check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.processor_cost_versions(id),
  rollback_of_version_id uuid null references public.processor_cost_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  provider_code text null check (provider_code is null or provider_code in ('stripe','airwallex','mock','bank_wire','alipay','wechat_pay')),
  payment_method text null,
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  fee_direction text not null default 'cost_internal' check (fee_direction in ('cost_internal','customer_surcharge')),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or (rate_bp >= 0 and rate_bp <= 10000)),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  fixed_cost_minor bigint null check (fixed_cost_minor is null or fixed_cost_minor >= 0),
  settlement_delay_days integer null check (settlement_delay_days is null or settlement_delay_days >= 0),

  constraint processor_cost_versions_scope_ver_uniq unique (scope_key, version),
  constraint processor_cost_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint processor_cost_versions_internal_unpub check (
    (rate_status <> 'INTERNAL_COST' and fee_direction <> 'cost_internal')
    or (published = false and customer_visible = false)
  ),
  constraint processor_cost_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint processor_cost_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint processor_cost_versions_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then coalesce(amount_minor, fixed_cost_minor)
        when rate_status in ('FIXED','USAGE') then coalesce(amount_minor, fixed_cost_minor)
        else amount_minor
      end,
      rate_bp,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index processor_cost_versions_one_active_idx on public.processor_cost_versions (scope_key) where status = 'active';
create index processor_cost_versions_scheduled_idx on public.processor_cost_versions (effective_from) where status = 'scheduled';

alter table public.processor_cost_versions enable row level security;
revoke all on table public.processor_cost_versions from public, anon;
grant select on table public.processor_cost_versions to authenticated;
create policy processor_cost_versions_staff_read on public.processor_cost_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_processor_cost_versions
  before update or delete on public.processor_cost_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('processor_cost_versions', 'payments')
on conflict (table_name) do nothing;

-- Partner Commission Rule Versions (57)
create table public.partner_rule_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_payout' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null default 'exp:partner_commission' check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.partner_rule_versions(id),
  rollback_of_version_id uuid null references public.partner_rule_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  partner_id uuid null references public.dropship_partners(id) on delete cascade,
  rule_kind text null check (rule_kind is null or rule_kind in ('percent_of_plan_fee','fixed_per_merchant','percent_of_gmv')),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or (rate_bp >= 0 and rate_bp <= 10000)),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  duration_months integer null check (duration_months is null or (duration_months >= 1 and duration_months <= 120)),
  clawback_on_refund boolean not null default true,

  constraint partner_rule_versions_scope_ver_uniq unique (scope_key, version),
  constraint partner_rule_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint partner_rule_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint partner_rule_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint partner_rule_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint partner_rule_versions_shape check (
    public.pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, currency, min_amount_minor, max_amount_minor, published)
  )
);

create unique index partner_rule_versions_one_active_idx on public.partner_rule_versions (scope_key) where status = 'active';
create index partner_rule_versions_scheduled_idx on public.partner_rule_versions (effective_from) where status = 'scheduled';

alter table public.partner_rule_versions enable row level security;
revoke all on table public.partner_rule_versions from public, anon;
grant select on table public.partner_rule_versions to authenticated;
create policy partner_rule_versions_staff_read on public.partner_rule_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_partner_rule_versions
  before update or delete on public.partner_rule_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('partner_rule_versions', 'partners')
on conflict (table_name) do nothing;

-- Inter-Division Internal Charge Rule Versions (B10 internal_charge_rules)
create table public.internal_charge_rule_versions (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_order' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.internal_charge_rule_versions(id),
  rollback_of_version_id uuid null references public.internal_charge_rule_versions(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  rule_code text null,
  from_division_code text null check (from_division_code is null or from_division_code in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS')),
  to_division_code text null check (to_division_code is null or to_division_code in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS')),
  charge_kind text null check (charge_kind is null or charge_kind in ('pick_pack_handling','outbound_freight_passthrough','sourcing_goods_transfer','return_restocking')),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),

  constraint internal_charge_rule_versions_scope_ver_uniq unique (scope_key, version),
  constraint internal_charge_rule_versions_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint internal_charge_rule_versions_distinct_divs check (from_division_code is null or to_division_code is null or from_division_code <> to_division_code),
  constraint internal_charge_rule_versions_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint internal_charge_rule_versions_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint internal_charge_rule_versions_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint internal_charge_rule_versions_shape check (
    public.pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, currency, min_amount_minor, max_amount_minor, published)
  )
);

create unique index internal_charge_rule_versions_one_active_idx on public.internal_charge_rule_versions (scope_key) where status = 'active';
create index internal_charge_rule_versions_scheduled_idx on public.internal_charge_rule_versions (effective_from) where status = 'scheduled';

alter table public.internal_charge_rule_versions enable row level security;
revoke all on table public.internal_charge_rule_versions from public, anon;
grant select on table public.internal_charge_rule_versions to authenticated;
create policy internal_charge_rule_versions_staff_read on public.internal_charge_rule_versions
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_internal_charge_rule_versions
  before update or delete on public.internal_charge_rule_versions
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('internal_charge_rule_versions', 'finance')
on conflict (table_name) do nothing;

-- ───────────────────────── 4. Customer Contracts, Promotions & Min/Max Charge Rules (§1.3) ─────────────────────────
create table public.customer_contract_rates (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'unset' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.customer_contract_rates(id),
  rollback_of_version_id uuid null references public.customer_contract_rates(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  org_id uuid null references public.organizations(id) on delete cascade,
  service_code text null,
  plan_code text null,
  warehouse_code text null references public.warehouses(code) on update cascade on delete restrict,
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  product_id uuid null references public.products(id) on delete cascade,
  division_code text null check (division_code is null or division_code in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET')),
  precedence_priority integer not null default 1 check (precedence_priority >= 1),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  discount_bp integer null check (discount_bp is null or (discount_bp >= 0 and discount_bp <= 10000)),
  min_margin_bp integer null check (min_margin_bp is null or min_margin_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  min_monthly_minor bigint null check (min_monthly_minor is null or min_monthly_minor >= 0),

  constraint customer_contract_rates_scope_ver_uniq unique (scope_key, version),
  constraint customer_contract_rates_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint customer_contract_rates_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint customer_contract_rates_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint customer_contract_rates_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint customer_contract_rates_shape check (
    public.pricing_rate_shape_valid(
      rate_status,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then coalesce(amount_minor, min_monthly_minor)
        else amount_minor
      end,
      case
        when rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') then coalesce(rate_bp, discount_bp, min_margin_bp)
        when rate_status = 'PERCENTAGE' then coalesce(rate_bp, discount_bp)
        else rate_bp
      end,
      currency,
      min_amount_minor,
      max_amount_minor,
      published
    )
  )
);

create unique index customer_contract_rates_one_active_idx on public.customer_contract_rates (scope_key) where status = 'active';
create index customer_contract_rates_scheduled_idx on public.customer_contract_rates (effective_from) where status = 'scheduled';
create index customer_contract_rates_org_idx on public.customer_contract_rates (org_id, service_code, status);

alter table public.customer_contract_rates enable row level security;
revoke all on table public.customer_contract_rates from public, anon;
grant select on table public.customer_contract_rates to authenticated;
create policy customer_contract_rates_staff_read on public.customer_contract_rates
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_customer_contract_rates
  before update or delete on public.customer_contract_rates
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('customer_contract_rates', 'contracts')
on conflict (table_name) do nothing;

-- Promotions (non-stacking by default: stackable = false per §1.3)
create table public.promotion_rules (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'fixed_flat' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.promotion_rules(id),
  rollback_of_version_id uuid null references public.promotion_rules(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  promo_code text null,
  service_code text null,
  division_code text null check (division_code is null or division_code in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET')),
  plan_code text null,
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),
  org_id uuid null references public.organizations(id) on delete cascade,

  discount_kind text null check (discount_kind is null or discount_kind in ('percentage','fixed','free_trial_extension','waiver')),
  stackable boolean not null default false,
  stack_group text null,
  requires_min_margin_check boolean not null default true,
  min_order_minor bigint null check (min_order_minor is null or min_order_minor >= 0),
  max_redemptions integer null check (max_redemptions is null or max_redemptions >= 1),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or (rate_bp >= 0 and rate_bp <= 10000)),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),

  constraint promotion_rules_scope_ver_uniq unique (scope_key, version),
  constraint promotion_rules_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint promotion_rules_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint promotion_rules_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint promotion_rules_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint promotion_rules_shape check (
    public.pricing_rate_shape_valid(rate_status, amount_minor, rate_bp, currency, min_amount_minor, max_amount_minor, published)
  )
);

create unique index promotion_rules_one_active_idx on public.promotion_rules (scope_key) where status = 'active';
create index promotion_rules_scheduled_idx on public.promotion_rules (effective_from) where status = 'scheduled';

alter table public.promotion_rules enable row level security;
revoke all on table public.promotion_rules from public, anon;
grant select on table public.promotion_rules to authenticated;
create policy promotion_rules_staff_read on public.promotion_rules
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_promotion_rules
  before update or delete on public.promotion_rules
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('promotion_rules', 'promotions')
on conflict (table_name) do nothing;

-- Min / Max Charge Bound Rules (§1.3)
create table public.charge_bound_rules (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft','submitted','approved','scheduled','active','superseded','rejected','withdrawn','cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'UNSET',
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'per_order' check (public.pricing_valid_unit(unit)),
  rounding_code text not null default 'half_up' check (public.pricing_valid_rounding(rounding_code)),
  accounting_code text null check (accounting_code is null or accounting_code ~ '^[a-z0-9_:]+$'),
  customer_visible boolean not null default false,
  published boolean not null default false,
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.charge_bound_rules(id),
  rollback_of_version_id uuid null references public.charge_bound_rules(id),
  note text null,
  reject_reason text null,
  proposed_by uuid not null,
  submitted_by uuid null,
  submitted_at timestamptz null,
  approved_by uuid null,
  approved_at timestamptz null,
  approval_kind text null check (approval_kind is null or approval_kind in ('second_person','owner_override','rollback_restore')),
  override_reason text null check (override_reason is null or length(btrim(override_reason)) between 10 and 1000),
  published_by uuid null,
  published_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  target_scope text not null default 'line' check (target_scope in ('line','order','monthly_account','invoice','shipment','withdrawal')),
  division_code text null check (division_code is null or division_code in ('SRC','MMB','POOL','TK','3PL','SHIP','DS','ADS','SAAS','WALLET')),
  service_code text null,
  org_id uuid null references public.organizations(id) on delete cascade,
  warehouse_code text null references public.warehouses(code) on update cascade on delete restrict,
  plan_code text null,
  country char(2) null check (country is null or country ~ '^[A-Z]{2}$'),

  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  rate_bp integer null check (rate_bp is null or rate_bp >= 0),
  min_amount_minor bigint null check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint null check (max_amount_minor is null or max_amount_minor >= 0),
  min_monthly_minor bigint null check (min_monthly_minor is null or min_monthly_minor >= 0),
  max_monthly_minor bigint null check (max_monthly_minor is null or max_monthly_minor >= 0),

  constraint charge_bound_rules_scope_ver_uniq unique (scope_key, version),
  constraint charge_bound_rules_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint charge_bound_rules_monthly_bounds check (max_monthly_minor is null or min_monthly_minor is null or max_monthly_minor >= min_monthly_minor),
  constraint charge_bound_rules_internal_unpub check (rate_status <> 'INTERNAL_COST' or (published = false and customer_visible = false)),
  constraint charge_bound_rules_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override','rollback_restore') and override_reason is not null)
  ),
  constraint charge_bound_rules_override_shape check ((approval_kind in ('owner_override','rollback_restore')) = (override_reason is not null)),
  constraint charge_bound_rules_shape check (
    (amount_minor is null or amount_minor >= 0)
    and (rate_bp is null or rate_bp >= 0)
    and (min_amount_minor is null or min_amount_minor >= 0)
    and (max_amount_minor is null or (max_amount_minor >= 0 and (min_amount_minor is null or max_amount_minor >= min_amount_minor)))
    and (rate_status not in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') or (amount_minor is null and rate_bp is null and min_amount_minor is null and max_amount_minor is null and min_monthly_minor is null and max_monthly_minor is null))
    and (rate_status not in ('FIXED','USAGE') or ((amount_minor is not null or min_amount_minor is not null or max_amount_minor is not null or min_monthly_minor is not null) and currency is not null))
    and (rate_status <> 'PERCENTAGE' or (rate_bp is not null and rate_bp >= 0))
    and (rate_status <> 'INTERNAL_COST' or coalesce(published, false) = false)
  )
);

create unique index charge_bound_rules_one_active_idx on public.charge_bound_rules (scope_key) where status = 'active';
create index charge_bound_rules_scheduled_idx on public.charge_bound_rules (effective_from) where status = 'scheduled';

alter table public.charge_bound_rules enable row level security;
revoke all on table public.charge_bound_rules from public, anon;
grant select on table public.charge_bound_rules to authenticated;
create policy charge_bound_rules_staff_read on public.charge_bound_rules
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

create trigger trg_guard_charge_bound_rules
  before update or delete on public.charge_bound_rules
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('charge_bound_rules', 'bounds')
on conflict (table_name) do nothing;

-- ───────────────────────── 5. Bulk Draft Import, Tiers, Plans & Notice RPCs ─────────────────────────
create table public.pricing_batch_drafts (
  id uuid primary key default gen_random_uuid(),
  target_table text not null references public.pricing_governed_tables(table_name) on delete restrict,
  source_format text not null check (source_format in ('csv','json','paste')),
  row_count integer not null check (row_count >= 0),
  created_version_ids uuid[] not null default '{}',
  validation_report jsonb not null default '{}'::jsonb,
  status text not null default 'draft' check (status in ('draft','rejected')),
  proposed_by uuid not null,
  note text null,
  created_at timestamptz not null default now()
);

alter table public.pricing_batch_drafts enable row level security;
revoke all on table public.pricing_batch_drafts from public, anon;
grant select on table public.pricing_batch_drafts to authenticated;
create policy pricing_batch_drafts_staff_read on public.pricing_batch_drafts
  for select to authenticated
  using (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing','view') or public.can('finance','view') or public.can('services','view') or public.is_admin())
  );

-- Staff RPC to upsert subscription plan catalog metadata
create or replace function public.pricing_upsert_subscription_plan(
  p_code text,
  p_service_scope text,
  p_name text,
  p_description text default null,
  p_sort_order integer default 0,
  p_active boolean default false
)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.pricing_can('propose') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();

  insert into public.subscription_plans (code, service_scope, name, description, sort_order, active)
  values (
    lower(btrim(p_code)),
    lower(btrim(p_service_scope)),
    btrim(p_name),
    nullif(btrim(coalesce(p_description, '')), ''),
    coalesce(p_sort_order, 0),
    coalesce(p_active, false)
  )
  on conflict (code) do update
    set service_scope = excluded.service_scope,
        name = excluded.name,
        description = excluded.description,
        sort_order = excluded.sort_order,
        active = excluded.active,
        updated_at = now();

  perform public.write_audit('pricing_plan.upserted', 'subscription_plans', lower(btrim(p_code)), jsonb_build_object('service_scope', lower(btrim(p_service_scope)), 'active', coalesce(p_active, false)));
  return lower(btrim(p_code));
end $$;

revoke all on function public.pricing_upsert_subscription_plan(text, text, text, text, integer, boolean) from public, anon;
grant execute on function public.pricing_upsert_subscription_plan(text, text, text, text, integer, boolean) to authenticated, service_role;

-- Staff RPC to create/publish/unpublish peak surcharge customer notices
create or replace function public.pricing_upsert_peak_notice(
  p_id uuid default null,
  p_peak_surcharge_id uuid default null,
  p_title text default null,
  p_message text default null,
  p_start_at timestamptz default null,
  p_end_at timestamptz default null,
  p_country text default null,
  p_method text default null,
  p_freight_mode text default null,
  p_division_code text default null,
  p_effective_timezone text default 'UTC',
  p_published boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_tz text := coalesce(nullif(btrim(coalesce(p_effective_timezone, '')), ''), 'UTC');
  v_pub boolean := coalesce(p_published, false);
begin
  if v_pub then
    if not public.pricing_can('publish') then
      raise exception 'FORBIDDEN: pricing:publish required to publish peak notice';
    end if;
  else
    if not public.pricing_can('propose') then
      raise exception 'FORBIDDEN';
    end if;
  end if;
  perform public.require_step_up();
  if not exists (select 1 from pg_timezone_names where name = v_tz) then
    raise exception 'INVALID_TIMEZONE: unknown timezone %', v_tz;
  end if;
  if p_start_at is null then
    raise exception 'INVALID_DATE: start_at required';
  end if;
  if p_end_at is not null and p_end_at <= p_start_at then
    raise exception 'INVALID_DATE_RANGE: end_at must be after start_at';
  end if;

  if p_id is null then
    insert into public.shipping_peak_notices (
      peak_surcharge_id, division_code, country, method, freight_mode,
      start_at, end_at, effective_timezone, title, message,
      published, created_by, published_by, published_at
    ) values (
      p_peak_surcharge_id,
      nullif(upper(btrim(coalesce(p_division_code, ''))), ''),
      nullif(upper(btrim(coalesce(p_country, ''))), ''),
      nullif(lower(btrim(coalesce(p_method, ''))), ''),
      nullif(lower(btrim(coalesce(p_freight_mode, ''))), ''),
      p_start_at,
      p_end_at,
      v_tz,
      btrim(coalesce(p_title, '')),
      btrim(coalesce(p_message, '')),
      v_pub,
      v_uid,
      case when v_pub then v_uid else null end,
      case when v_pub then now() else null end
    )
    returning id into v_id;
  else
    update public.shipping_peak_notices
       set peak_surcharge_id = coalesce(p_peak_surcharge_id, peak_surcharge_id),
           division_code = case when p_division_code is null then division_code else nullif(upper(btrim(p_division_code)), '') end,
           country = case when p_country is null then country else nullif(upper(btrim(p_country)), '') end,
           method = case when p_method is null then method else nullif(lower(btrim(p_method)), '') end,
           freight_mode = case when p_freight_mode is null then freight_mode else nullif(lower(btrim(p_freight_mode)), '') end,
           start_at = p_start_at,
           end_at = p_end_at,
           effective_timezone = v_tz,
           title = coalesce(nullif(btrim(coalesce(p_title, '')), ''), title),
           message = coalesce(nullif(btrim(coalesce(p_message, '')), ''), message),
           published = v_pub,
           published_by = case when v_pub then v_uid else null end,
           published_at = case when v_pub then now() else null end,
           updated_at = now()
     where id = p_id
     returning id into v_id;
    if v_id is null then
      raise exception 'NOT_FOUND';
    end if;
  end if;

  perform public.write_audit('pricing_peak_notice.upserted', 'shipping_peak_notices', v_id::text, jsonb_build_object('published', v_pub));
  return v_id;
end $$;

revoke all on function public.pricing_upsert_peak_notice(uuid, uuid, text, text, timestamptz, timestamptz, text, text, text, text, text, boolean) from public, anon;
grant execute on function public.pricing_upsert_peak_notice(uuid, uuid, text, text, timestamptz, timestamptz, text, text, text, text, text, boolean) to authenticated, service_role;

-- Staff RPC to set tier brackets on a draft service_rate_versions or purchasing_commission_versions row
create or replace function public.pricing_set_rate_tiers(
  p_tier_table text,
  p_version_id uuid,
  p_tiers jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := lower(btrim(coalesce(p_tier_table, '')));
  v_elem jsonb;
  v_idx integer := 0;
  v_min numeric;
  v_max numeric;
  v_prev_max numeric := null;
  v_amt bigint;
  v_bp integer;
  v_floor bigint;
  v_cur text;
begin
  if not public.pricing_can('propose') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();

  if v_tbl not in ('service_rate_tiers', 'purchasing_commission_tiers') then
    raise exception 'INVALID_TIER_TABLE: %', p_tier_table;
  end if;
  if p_tiers is null or jsonb_typeof(p_tiers) <> 'array' or jsonb_array_length(p_tiers) = 0 then
    raise exception 'INVALID_TIERS: non-empty JSON array required';
  end if;

  perform set_config('octopus.allow_pricing_version_transition', 'true', true);
  begin
    if v_tbl = 'service_rate_tiers' then
      delete from public.service_rate_tiers where rate_version_id = p_version_id;
      for v_elem in select value from jsonb_array_elements(p_tiers) order by (value ->> 'min_qty')::numeric asc loop
        v_idx := v_idx + 1;
        v_min := (v_elem ->> 'min_qty')::numeric;
        v_max := case when (v_elem ->> 'max_qty') is null then null else (v_elem ->> 'max_qty')::numeric end;
        v_amt := case when (v_elem ->> 'amount_minor') is null then null else (v_elem ->> 'amount_minor')::bigint end;
        v_bp := case when (v_elem ->> 'rate_bp') is null then null else (v_elem ->> 'rate_bp')::integer end;
        v_cur := upper(btrim(coalesce(nullif(v_elem ->> 'currency', ''), 'USD')));
        if v_min < 0 or (v_amt is not null and v_amt < 0) or (v_bp is not null and v_bp < 0) then
          raise exception 'NEGATIVE_VALUE: tier row % contains negative value', v_idx;
        end if;
        if v_prev_max is null and v_idx > 1 then
          raise exception 'OVERLAPPING_INTERVAL: open-ended bracket precedes row %', v_idx;
        end if;
        if v_prev_max is not null and v_min <= v_prev_max then
          raise exception 'OVERLAPPING_INTERVAL: tier row % overlaps prior tier', v_idx;
        end if;
        insert into public.service_rate_tiers (rate_version_id, tier_order, min_qty, max_qty, amount_minor, rate_bp, currency)
        values (p_version_id, v_idx, v_min, v_max, v_amt, v_bp, v_cur);
        v_prev_max := v_max;
      end loop;
    else
      delete from public.purchasing_commission_tiers where rate_version_id = p_version_id;
      for v_elem in select value from jsonb_array_elements(p_tiers) order by (value ->> 'min_order_value_minor')::bigint asc loop
        v_idx := v_idx + 1;
        v_min := (v_elem ->> 'min_order_value_minor')::bigint;
        v_max := case when (v_elem ->> 'max_order_value_minor') is null then null else (v_elem ->> 'max_order_value_minor')::bigint end;
        v_amt := case when (v_elem ->> 'amount_minor') is null then null else (v_elem ->> 'amount_minor')::bigint end;
        v_bp := case when (v_elem ->> 'rate_bp') is null then null else (v_elem ->> 'rate_bp')::integer end;
        v_floor := case when (v_elem ->> 'floor_amount_minor') is null then null else (v_elem ->> 'floor_amount_minor')::bigint end;
        v_cur := upper(btrim(coalesce(nullif(v_elem ->> 'currency', ''), 'USD')));
        if v_min < 0 or (v_amt is not null and v_amt < 0) or (v_bp is not null and v_bp < 0) or (v_floor is not null and v_floor < 0) then
          raise exception 'NEGATIVE_VALUE: tier row % contains negative value', v_idx;
        end if;
        if v_prev_max is null and v_idx > 1 then
          raise exception 'OVERLAPPING_INTERVAL: open-ended bracket precedes row %', v_idx;
        end if;
        if v_prev_max is not null and v_min <= v_prev_max then
          raise exception 'OVERLAPPING_INTERVAL: tier row % overlaps prior tier', v_idx;
        end if;
        insert into public.purchasing_commission_tiers (
          rate_version_id, tier_order, min_order_value_minor, max_order_value_minor, amount_minor, rate_bp, floor_amount_minor, currency
        ) values (p_version_id, v_idx, v_min, v_max, v_amt, v_bp, v_floor, v_cur);
        v_prev_max := v_max;
      end loop;
    end if;
  exception when others then
    perform set_config('octopus.allow_pricing_version_transition', '', true);
    raise;
  end;
  perform set_config('octopus.allow_pricing_version_transition', '', true);

  perform public.write_audit('pricing_tiers.updated', v_tbl, p_version_id::text, jsonb_build_object('tier_count', v_idx));
  return jsonb_build_object('table', v_tbl, 'version_id', p_version_id, 'tier_count', v_idx);
end $$;

revoke all on function public.pricing_set_rate_tiers(text, uuid, jsonb) from public, anon;
grant execute on function public.pricing_set_rate_tiers(text, uuid, jsonb) to authenticated, service_role;

-- Internal RFC-4180 CSV / TSV parser returning array of JSON objects with raw string values (service_role only)
create or replace function public._pricing_parse_csv_to_jsonb(p_csv text)
returns jsonb
language plpgsql
immutable
security definer
set search_path = public
as $$
declare
  v_text text := replace(replace(coalesce(p_csv, ''), E'\r\n', E'\n'), E'\r', E'\n');
  v_len integer := length(v_text);
  v_i integer := 1;
  v_ch text;
  v_in_quote boolean := false;
  v_cell text := '';
  v_row text[] := '{}';
  v_rows jsonb := '[]'::jsonb;
  v_headers text[] := null;
  v_delim text := ',';
  v_first_line text;
  v_obj jsonb;
  v_k integer;
  v_val text;
begin
  if btrim(v_text) = '' then
    return '[]'::jsonb;
  end if;

  v_first_line := split_part(v_text, E'\n', 1);
  if position(E'\t' in v_first_line) > 0 and position(',' in v_first_line) = 0 then
    v_delim := E'\t';
  end if;

  while v_i <= v_len loop
    v_ch := substr(v_text, v_i, 1);
    if v_in_quote then
      if v_ch = '"' then
        if v_i < v_len and substr(v_text, v_i + 1, 1) = '"' then
          v_cell := v_cell || '"';
          v_i := v_i + 1;
        else
          v_in_quote := false;
        end if;
      else
        v_cell := v_cell || v_ch;
      end if;
    else
      if v_ch = '"' then
        v_in_quote := true;
      elsif v_ch = v_delim then
        v_row := array_append(v_row, v_cell);
        v_cell := '';
      elsif v_ch = E'\n' then
        v_row := array_append(v_row, v_cell);
        v_cell := '';
        if not (cardinality(v_row) = 1 and btrim(v_row[1]) = '') then
          if v_headers is null then
            select array_agg(btrim(h)) into v_headers from unnest(v_row) h;
          else
            v_obj := '{}'::jsonb;
            for v_k in 1..cardinality(v_headers) loop
              v_val := case when v_k <= cardinality(v_row) then btrim(v_row[v_k]) else '' end;
              if v_headers[v_k] <> '' then
                if v_val = '' or lower(v_val) = 'null' then
                  v_obj := v_obj || jsonb_build_object(v_headers[v_k], null);
                else
                  v_obj := v_obj || jsonb_build_object(v_headers[v_k], v_val);
                end if;
              end if;
            end loop;
            v_rows := v_rows || jsonb_build_array(v_obj);
          end if;
        end if;
        v_row := '{}';
      else
        v_cell := v_cell || v_ch;
      end if;
    end if;
    v_i := v_i + 1;
  end loop;

  if v_cell <> '' or cardinality(v_row) > 0 then
    v_row := array_append(v_row, v_cell);
    if not (cardinality(v_row) = 1 and btrim(v_row[1]) = '') then
      if v_headers is not null then
        v_obj := '{}'::jsonb;
        for v_k in 1..cardinality(v_headers) loop
          v_val := case when v_k <= cardinality(v_row) then btrim(v_row[v_k]) else '' end;
          if v_headers[v_k] <> '' then
            if v_val = '' or lower(v_val) = 'null' then
              v_obj := v_obj || jsonb_build_object(v_headers[v_k], null);
            else
              v_obj := v_obj || jsonb_build_object(v_headers[v_k], v_val);
            end if;
          end if;
        end loop;
        v_rows := v_rows || jsonb_build_array(v_obj);
      end if;
    end if;
  end if;

  return v_rows;
end $$;

revoke all on function public._pricing_parse_csv_to_jsonb(text) from public, anon, authenticated;
grant execute on function public._pricing_parse_csv_to_jsonb(text) to service_role;

-- Staff RPC: Bulk-create DRAFT versions from pasted/CSV/JSON payload.
-- All-or-nothing validation; returns structured validation report with row numbers; NEVER echoes commercial values in logs/errors; NEVER activates.
create or replace function public.pricing_bulk_create_drafts(
  p_table text,
  p_rows jsonb default null,
  p_csv_text text default null,
  p_source_format text default 'json',
  p_note text default null,
  p_require_contiguous boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := public._pricing_governed_whitelist(p_table);
  v_uid uuid := auth.uid();
  v_fmt text := lower(btrim(coalesce(nullif(p_source_format, ''), 'json')));
  v_rows jsonb;
  v_protected text[] := array[
    'id','version',
    'superseded_at','supersedes_version_id','rollback_of_version_id','reject_reason',
    'proposed_by','submitted_by','submitted_at','approved_by','approved_at',
    'approval_kind','override_reason','published_by','published_at','created_at','updated_at'
  ];
  v_errors jsonb := '[]'::jsonb;
  v_row_count integer;
  v_i integer;
  v_item jsonb;
  v_key text;
  v_val_txt text;
  v_udt text;
  v_scale integer;
  v_dec_part text;
  v_num numeric;
  v_ts_from timestamptz;
  v_ts_to timestamptz;
  v_tz text;
  v_rate_status text;
  v_unit text;
  v_storage_unit text;
  v_rounding text;
  v_cur text;
  v_published boolean;
  v_cust_vis boolean;
  v_min_amt bigint;
  v_max_amt bigint;
  v_min_age integer;
  v_max_age integer;
  v_days_min integer;
  v_days_max integer;
  v_norm_rows jsonb := '[]'::jsonb;
  v_clean_payload jsonb;
  v_scope text;
  v_row_note text;
  v_age_rec record;
  v_prev_group text := null;
  v_prev_age_max integer := null;
  v_prev_row integer := null;
  v_date_rec record;
  v_prev_date_grp text := null;
  v_prev_ts_to timestamptz := null;
  v_prev_date_row integer := null;
  v_draft_id uuid;
  v_draft_ids uuid[] := '{}';
  v_batch_id uuid;
  v_error_codes text[];
  v_report jsonb;
  v_amt bigint;
  v_bp integer;
begin
  if not public.pricing_can('propose') then
    raise exception 'FORBIDDEN';
  end if;
  perform public.require_step_up();
  if v_uid is null then
    raise exception 'ACTOR_REQUIRED';
  end if;
  if v_fmt not in ('csv','json','paste') then
    raise exception 'INVALID_FORMAT: expected csv, json, or paste';
  end if;

  if p_csv_text is not null and btrim(p_csv_text) <> '' then
    v_rows := public._pricing_parse_csv_to_jsonb(p_csv_text);
  else
    v_rows := p_rows;
  end if;

  if v_rows is null or jsonb_typeof(v_rows) <> 'array' or jsonb_array_length(v_rows) = 0 then
    v_errors := jsonb_build_array(jsonb_build_object(
      'row_number', 0, 'field', 'payload', 'code', 'EMPTY_PAYLOAD',
      'message', 'At least one row is required for bulk draft import'
    ));
    v_report := jsonb_build_object('row_count', 0, 'error_count', 1, 'errors', v_errors);
    perform public.write_audit('pricing_batch.validation_failed', v_tbl, 'batch', jsonb_build_object('row_count', 0, 'error_count', 1, 'error_codes', array['EMPTY_PAYLOAD']));
    return jsonb_build_object('ok', false, 'status', 'rejected', 'batch_id', null, 'created_count', 0, 'draft_ids', '[]'::jsonb, 'error_count', 1, 'errors', v_errors);
  end if;

  v_row_count := jsonb_array_length(v_rows);

  for v_i in 1..v_row_count loop
    v_item := v_rows -> (v_i - 1);
    if jsonb_typeof(v_item) <> 'object' then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row_number', v_i, 'field', 'row', 'code', 'INVALID_ROW_OBJECT',
        'message', format('Row %s must be a JSON object', v_i)
      ));
      continue;
    end if;

    v_clean_payload := '{}'::jsonb;
    v_scope := coalesce(nullif(btrim(coalesce(v_item ->> 'scope_key', '')), ''), 'default');
    v_row_note := coalesce(nullif(btrim(coalesce(v_item ->> 'note', '')), ''), nullif(btrim(coalesce(p_note, '')), ''));
    v_rate_status := coalesce(nullif(btrim(coalesce(v_item ->> 'rate_status', '')), ''), 'UNSET');
    v_cur := upper(coalesce(nullif(btrim(coalesce(v_item ->> 'currency', '')), ''), 'USD'));
    v_published := false;
    v_cust_vis := false;
    v_ts_from := null;
    v_ts_to := null;
    v_min_amt := null;
    v_max_amt := null;
    v_min_age := null;
    v_max_age := null;
    v_days_min := null;
    v_days_max := null;
    v_amt := null;
    v_bp := null;

    if (v_item ? 'status') and nullif(btrim(coalesce(v_item ->> 'status', '')), '') is not null
       and lower(btrim(v_item ->> 'status')) <> 'draft' then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row_number', v_i, 'field', 'status', 'code', 'INVALID_STATUS_DRAFT_ONLY',
        'message', format('Row %s: bulk import creates draft rows only (cannot activate)', v_i)
      ));
    end if;

    if (v_item ? 'published') and lower(coalesce(v_item ->> 'published', 'false')) = 'true' then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row_number', v_i, 'field', 'published', 'code', 'PUBLISH_NOT_ALLOWED_IN_BULK_DRAFT',
        'message', format('Row %s: bulk draft import cannot mark versions published', v_i)
      ));
    end if;

    if (v_item ? 'effective_timezone') and nullif(btrim(coalesce(v_item ->> 'effective_timezone', '')), '') is not null then
      v_tz := btrim(v_item ->> 'effective_timezone');
      if not exists (select 1 from pg_timezone_names where name = v_tz) then
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row_number', v_i, 'field', 'effective_timezone', 'code', 'INVALID_TIMEZONE',
          'message', format('Row %s: unknown effective_timezone', v_i)
        ));
      end if;
    end if;

    for v_key in select key from jsonb_object_keys(v_item) as key loop
      if v_key in ('scope_key', 'note', 'status', 'published') then
        continue;
      end if;
      if v_key = any(v_protected) then
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row_number', v_i, 'field', v_key, 'code', 'FORBIDDEN_FIELD',
          'message', format('Row %s: governance column %s cannot be set in bulk draft', v_i, v_key)
        ));
        continue;
      end if;

      select c.udt_name, c.numeric_scale into v_udt, v_scale
        from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = v_tbl and c.column_name = v_key;

      if v_udt is null then
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row_number', v_i, 'field', v_key, 'code', 'INVALID_FIELD',
          'message', format('Row %s: unknown field %s', v_i, v_key)
        ));
        continue;
      end if;

      if jsonb_typeof(v_item -> v_key) = 'null' then
        v_clean_payload := v_clean_payload || jsonb_build_object(v_key, null);
        continue;
      end if;

      v_val_txt := btrim(v_item ->> v_key);
      if v_val_txt = '' then
        v_clean_payload := v_clean_payload || jsonb_build_object(v_key, null);
        continue;
      end if;

      -- Type & precision & non-negative validation (never echo raw numeric value!)
      if v_udt in ('int2','int4','int8') then
        if v_val_txt ~ '^-?[0-9]+\.[0-9]+$' then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'INVALID_PRECISION',
            'message', format('Row %s: field %s requires an integer value (minor units)', v_i, v_key)
          ));
          continue;
        elsif v_val_txt !~ '^-?[0-9]+$' then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'INVALID_NUMBER',
            'message', format('Row %s: field %s must be a valid integer', v_i, v_key)
          ));
          continue;
        end if;
        begin
          v_num := v_val_txt::numeric;
        exception when others then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'INVALID_NUMBER',
            'message', format('Row %s: field %s exceeds integer range', v_i, v_key)
          ));
          continue;
        end;
        if v_num < 0 then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'NEGATIVE_VALUE',
            'message', format('Row %s: field %s cannot be negative', v_i, v_key)
          ));
          continue;
        end if;
        if v_key = 'amount_minor' then v_amt := v_num::bigint; end if;
        if v_key = 'rate_bp' then v_bp := v_num::integer; end if;
        if v_key = 'min_amount_minor' then v_min_amt := v_num::bigint; end if;
        if v_key = 'max_amount_minor' then v_max_amt := v_num::bigint; end if;
        if v_key = 'min_age_days' then v_min_age := v_num::integer; end if;
        if v_key = 'max_age_days' then v_max_age := v_num::integer; end if;
        if v_key = 'days_min' then v_days_min := v_num::integer; end if;
        if v_key = 'days_max' then v_days_max := v_num::integer; end if;
      elsif v_udt = 'numeric' then
        if v_val_txt !~ '^-?[0-9]+(\.[0-9]+)?$' then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'INVALID_NUMBER',
            'message', format('Row %s: field %s must be numeric', v_i, v_key)
          ));
          continue;
        end if;
        if position('.' in v_val_txt) > 0 and v_scale is not null then
          v_dec_part := split_part(v_val_txt, '.', 2);
          if length(v_dec_part) > v_scale then
            v_errors := v_errors || jsonb_build_array(jsonb_build_object(
              'row_number', v_i, 'field', v_key, 'code', 'INVALID_PRECISION',
              'message', format('Row %s: field %s exceeds %s decimal places', v_i, v_key, v_scale)
            ));
            continue;
          end if;
        end if;
        v_num := v_val_txt::numeric;
        if v_num < 0 then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'NEGATIVE_VALUE',
            'message', format('Row %s: field %s cannot be negative', v_i, v_key)
          ));
          continue;
        end if;
        if v_key in ('exchange_rate','inverse_rate','volumetric_divisor') and v_num <= 0 then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'INVALID_POSITIVE_REQUIRED',
            'message', format('Row %s: field %s must be greater than zero', v_i, v_key)
          ));
          continue;
        end if;
      elsif v_udt = 'timestamptz' then
        begin
          if v_key = 'effective_from' then
            v_ts_from := v_val_txt::timestamptz;
          elsif v_key = 'effective_to' then
            v_ts_to := v_val_txt::timestamptz;
          else
            perform v_val_txt::timestamptz;
          end if;
        exception when others then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'INVALID_DATE',
            'message', format('Row %s: invalid timestamp in %s', v_i, v_key)
          ));
          continue;
        end;
      elsif v_udt = 'date' then
        begin
          perform v_val_txt::date;
        exception when others then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'INVALID_DATE',
            'message', format('Row %s: invalid date in %s', v_i, v_key)
          ));
          continue;
        end;
      elsif v_udt = 'pricing_rate_status' then
        if upper(v_val_txt) not in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED','FIXED','USAGE','PERCENTAGE','TIERED','PASS_THROUGH','INTERNAL_COST') then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'INVALID_RATE_STATUS',
            'message', format('Row %s: invalid rate_status', v_i)
          ));
          continue;
        end if;
        v_rate_status := upper(v_val_txt);
      elsif v_key in ('currency','base_currency','quote_currency','approval_threshold_currency') then
        if upper(v_val_txt) !~ '^[A-Z]{3}$' then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'INVALID_CURRENCY',
            'message', format('Row %s: %s must be a 3-letter ISO currency code', v_i, v_key)
          ));
          continue;
        end if;
        if v_key = 'currency' then v_cur := upper(v_val_txt); end if;
      elsif v_key = 'unit' then
        v_unit := lower(v_val_txt);
        if not public.pricing_valid_unit(v_unit) then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', 'unit', 'code', 'INVALID_UNIT',
            'message', format('Row %s: invalid unit vocabulary value', v_i)
          ));
          continue;
        end if;
      elsif v_key = 'storage_unit' then
        v_storage_unit := lower(v_val_txt);
        if v_storage_unit not in ('per_pallet_month','per_cbm_month','per_cbm_day','per_bin_day') then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', 'storage_unit', 'code', 'INVALID_UNIT',
            'message', format('Row %s: invalid storage_unit', v_i)
          ));
          continue;
        end if;
      elsif v_key = 'rounding_code' then
        v_rounding := lower(v_val_txt);
        if not public.pricing_valid_rounding(v_rounding) then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', 'rounding_code', 'code', 'INVALID_ROUNDING',
            'message', format('Row %s: invalid rounding_code', v_i)
          ));
          continue;
        end if;
      elsif v_key = 'customer_visible' then
        if lower(v_val_txt) = 'true' then v_cust_vis := true; end if;
      elsif v_udt = 'uuid' then
        begin
          perform v_val_txt::uuid;
        exception when others then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_i, 'field', v_key, 'code', 'INVALID_UUID',
            'message', format('Row %s: invalid UUID in %s', v_i, v_key)
          ));
          continue;
        end;
      end if;

      v_clean_payload := v_clean_payload || jsonb_build_object(v_key, v_item -> v_key);
    end loop;

    -- Cross-field row validations
    if v_ts_from is not null and v_ts_to is not null and v_ts_to <= v_ts_from then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row_number', v_i, 'field', 'effective_to', 'code', 'INVALID_DATE_RANGE',
        'message', format('Row %s: effective_to must be after effective_from', v_i)
      ));
    end if;

    if v_min_amt is not null and v_max_amt is not null and v_max_amt < v_min_amt then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row_number', v_i, 'field', 'max_amount_minor', 'code', 'INVALID_RANGE',
        'message', format('Row %s: max_amount_minor must be >= min_amount_minor', v_i)
      ));
    end if;

    if v_min_age is not null and v_max_age is not null and v_max_age < v_min_age then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row_number', v_i, 'field', 'max_age_days', 'code', 'INVALID_RANGE',
        'message', format('Row %s: max_age_days must be >= min_age_days', v_i)
      ));
    end if;

    if v_days_min is not null and v_days_max is not null and v_days_max < v_days_min then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row_number', v_i, 'field', 'days_max', 'code', 'INVALID_RANGE',
        'message', format('Row %s: days_max must be >= days_min', v_i)
      ));
    end if;

    if v_rate_status = 'INTERNAL_COST' and v_cust_vis then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row_number', v_i, 'field', 'customer_visible', 'code', 'INTERNAL_COST_UNPUBLISHABLE',
        'message', format('Row %s: INTERNAL_COST cannot be marked customer_visible', v_i)
      ));
    end if;

    if v_rate_status in ('UNSET','DISABLED','INCLUDED','QUOTE_REQUIRED') and (v_amt is not null or v_bp is not null or v_min_amt is not null or v_max_amt is not null) then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row_number', v_i, 'field', 'rate_status', 'code', 'INVALID_RATE_SHAPE',
        'message', format('Row %s: status %s requires null amount/rate fields', v_i, v_rate_status)
      ));
    elsif v_rate_status = 'PERCENTAGE' and v_bp is null and (v_item ->> 'freight_markup_bp') is null and (v_item ->> 'deposit_bp') is null and (v_item ->> 'discount_bp') is null then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row_number', v_i, 'field', 'rate_bp', 'code', 'INVALID_RATE_SHAPE',
        'message', format('Row %s: PERCENTAGE status requires rate_bp', v_i)
      ));
    end if;

    v_norm_rows := v_norm_rows || jsonb_build_array(jsonb_build_object(
      'row_number', v_i,
      'scope_key', v_scope,
      'note', v_row_note,
      'payload', v_clean_payload,
      'min_age_days', v_min_age,
      'max_age_days', v_max_age,
      'effective_from', v_ts_from,
      'effective_to', v_ts_to,
      'age_group', coalesce(v_item ->> 'warehouse_code', '*') || '|' || coalesce(v_item ->> 'plan_code', '*') || '|' || coalesce(v_item ->> 'org_id', '*') || '|' || coalesce(v_item ->> 'storage_unit', 'per_pallet_month'),
      'date_group', v_scope || '|' || coalesce(v_item ->> 'division_code', '*') || '|' || coalesce(v_item ->> 'country', '*') || '|' || coalesce(v_item ->> 'method', '*') || '|' || coalesce(v_item ->> 'freight_mode', '*') || '|' || coalesce(v_item ->> 'carrier_code', '*')
    ));
  end loop;

  -- Cross-row interval overlap & gap checks for wh_storage_age_tiers
  if v_tbl = 'wh_storage_age_tiers' then
    for v_age_rec in
      select
        (r ->> 'row_number')::integer as row_number,
        r ->> 'age_group' as age_group,
        (r ->> 'min_age_days')::integer as min_age_days,
        (r ->> 'max_age_days')::integer as max_age_days
      from jsonb_array_elements(v_norm_rows) r
      where (r ->> 'min_age_days') is not null
      order by r ->> 'age_group', (r ->> 'min_age_days')::integer asc, (r ->> 'row_number')::integer asc
    loop
      if v_prev_group is not null and v_age_rec.age_group = v_prev_group then
        if v_prev_age_max is null or v_age_rec.min_age_days <= v_prev_age_max then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_age_rec.row_number, 'field', 'min_age_days', 'code', 'OVERLAPPING_INTERVAL',
            'message', format('Row %s: age interval overlaps row %s', v_age_rec.row_number, v_prev_row)
          ));
        elsif v_age_rec.min_age_days > v_prev_age_max + 1 then
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row_number', v_age_rec.row_number, 'field', 'min_age_days', 'code', 'GAPPED_INTERVAL',
            'message', format('Row %s: age interval leaves a gap after row %s', v_age_rec.row_number, v_prev_row)
          ));
        end if;
      end if;
      v_prev_group := v_age_rec.age_group;
      v_prev_age_max := v_age_rec.max_age_days;
      v_prev_row := v_age_rec.row_number;
    end loop;
  end if;

  -- Cross-row date-window overlap & gap checks (for effective_from/effective_to rows in same group)
  for v_date_rec in
    select
      (r ->> 'row_number')::integer as row_number,
      r ->> 'date_group' as date_group,
      (r ->> 'effective_from')::timestamptz as eff_from,
      (r ->> 'effective_to')::timestamptz as eff_to
    from jsonb_array_elements(v_norm_rows) r
    where (r ->> 'effective_from') is not null
    order by r ->> 'date_group', (r ->> 'effective_from')::timestamptz asc, (r ->> 'row_number')::integer asc
  loop
    if v_prev_date_grp is not null and v_date_rec.date_group = v_prev_date_grp then
      if v_prev_ts_to is null or v_date_rec.eff_from < v_prev_ts_to then
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row_number', v_date_rec.row_number, 'field', 'effective_from', 'code', 'OVERLAPPING_INTERVAL',
          'message', format('Row %s: effective date window overlaps row %s', v_date_rec.row_number, v_prev_date_row)
        ));
      elsif coalesce(p_require_contiguous, false) and v_date_rec.eff_from > v_prev_ts_to then
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row_number', v_date_rec.row_number, 'field', 'effective_from', 'code', 'GAPPED_INTERVAL',
          'message', format('Row %s: effective date window leaves a gap after row %s', v_date_rec.row_number, v_prev_date_row)
        ));
      end if;
    end if;
    v_prev_date_grp := v_date_rec.date_group;
    v_prev_ts_to := v_date_rec.eff_to;
    v_prev_date_row := v_date_rec.row_number;
  end loop;

  if jsonb_array_length(v_errors) > 0 then
    select array_agg(distinct e ->> 'code') into v_error_codes from jsonb_array_elements(v_errors) e;
    perform public.write_audit(
      'pricing_batch.validation_failed', v_tbl, 'batch',
      jsonb_build_object('row_count', v_row_count, 'error_count', jsonb_array_length(v_errors), 'error_codes', coalesce(v_error_codes, '{}'))
    );
    return jsonb_build_object(
      'ok', false,
      'status', 'rejected',
      'batch_id', null,
      'created_count', 0,
      'draft_ids', '[]'::jsonb,
      'error_count', jsonb_array_length(v_errors),
      'errors', v_errors
    );
  end if;

  -- All rows validated -> insert drafts atomically (strictly drafts; never activates or publishes)
  for v_i in 1..v_row_count loop
    v_item := v_norm_rows -> (v_i - 1);
    v_draft_id := public.pricing_create_draft(
      v_tbl,
      v_item -> 'payload',
      v_item ->> 'scope_key',
      v_item ->> 'note',
      false
    );
    v_draft_ids := array_append(v_draft_ids, v_draft_id);
  end loop;

  v_report := jsonb_build_object('row_count', v_row_count, 'error_count', 0, 'errors', '[]'::jsonb);
  insert into public.pricing_batch_drafts (
    target_table, source_format, row_count, created_version_ids, validation_report, status, proposed_by, note
  ) values (
    v_tbl, v_fmt, v_row_count, v_draft_ids, v_report, 'draft', v_uid, nullif(btrim(coalesce(p_note, '')), '')
  )
  returning id into v_batch_id;

  perform public.write_audit(
    'pricing_batch.drafts_created', v_tbl, v_batch_id::text,
    jsonb_build_object('row_count', v_row_count, 'created_count', cardinality(v_draft_ids), 'source_format', v_fmt)
  );

  return jsonb_build_object(
    'ok', true,
    'status', 'draft',
    'batch_id', v_batch_id,
    'created_count', cardinality(v_draft_ids),
    'draft_ids', to_jsonb(v_draft_ids),
    'error_count', 0,
    'errors', '[]'::jsonb
  );
end $$;

revoke all on function public.pricing_bulk_create_drafts(text, jsonb, text, text, text, boolean) from public, anon;
grant execute on function public.pricing_bulk_create_drafts(text, jsonb, text, text, text, boolean) to authenticated, service_role;

-- ───────────────────────── 6. Customer-Safe Projection Views & RPCs (§5) ─────────────────────────
-- Strictly expose ONLY active + published + customer_visible + non-INTERNAL_COST rows in current effective window.
-- Zero internal cost, margin, markup, supplier, carrier_code, note, or staff actor columns exposed.

create view public.published_service_rates with (security_barrier = true) as
select
  id, scope_key, version, service_code, division_code, country, warehouse_code, plan_code,
  rate_status,
  public.pricing_classify(amount_minor, rate_status) as display_state,
  amount_minor, currency, unit, rounding_code,
  priority_surcharge_minor, special_line_minor, included_lines_cap, rfq_tier,
  trial_allowance_lifetime, allowance_reset_period, credit_unit_value_minor,
  sample_credit_eligible, sample_max_qty,
  per_manday_minor, per_sku_minor, per_asset_minor, package_minor,
  location_tier, certificate_scope, media_scope,
  effective_from, effective_to, effective_timezone
from public.service_rate_versions
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_service_rates from public;
grant select on public.published_service_rates to anon, authenticated, service_role;

create view public.published_tk_service_rates with (security_barrier = true) as
select
  id, scope_key, version, service_code, stage, country, division_code,
  rate_status,
  public.pricing_classify(amount_minor, rate_status) as display_state,
  amount_minor, rate_bp, currency, unit, rounding_code,
  included_travellers, extra_traveller_day_minor, free_drawings_allowance,
  extra_drawing_minor, extra_drawing_bp, extra_revision_minor,
  coordination_bp, am_waiver_threshold_minor, standalone_allowed,
  effective_from, effective_to, effective_timezone
from public.tk_service_versions
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_tk_service_rates from public;
grant select on public.published_tk_service_rates to anon, authenticated, service_role;

create view public.published_brand_rates with (security_barrier = true) as
select
  id, scope_key, version, product_id, division_code, country, plan_code,
  rate_status,
  public.pricing_classify(amount_minor, rate_status) as display_state,
  amount_minor, currency, unit, rounding_code,
  artwork_package_minor, artwork_standalone_minor, logo_only_minor,
  included_revisions, extra_revision_minor,
  custom_packaging_setup_minor, custom_packaging_unit_minor, custom_packaging_moq,
  pack_labour_unit_minor, pack_labour_base_minor, sample_setup_minor, deposit_bp,
  effective_from, effective_to, effective_timezone
from public.brand_rate_versions
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_brand_rates from public;
grant select on public.published_brand_rates to anon, authenticated, service_role;

create view public.published_brand_method_rates with (security_barrier = true) as
select
  id, scope_key, version, method_code, packaging_kind, country,
  rate_status,
  public.pricing_classify(coalesce(amount_minor, per_unit_minor, setup_plate_minor), rate_status) as display_state,
  amount_minor, currency, unit, rounding_code,
  setup_plate_minor, per_unit_minor, per_colour_minor, min_qty, extra_lead_days,
  effective_from, effective_to, effective_timezone
from public.brand_method_rates
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_brand_method_rates from public;
grant select on public.published_brand_method_rates to anon, authenticated, service_role;

create view public.published_pool_rates with (security_barrier = true) as
select
  id, scope_key, version, product_id, category_id, country,
  rate_status,
  public.pricing_classify(coalesce(amount_minor, participation_fee_minor), rate_status) as display_state,
  participation_fee_minor, deposit_bp, balance_bp, currency, unit, rounding_code,
  enforce_max_unit_price, pledge_expiry_minutes, balance_due_hours,
  effective_from, effective_to, effective_timezone
from public.pool_rate_versions
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_pool_rates from public;
grant select on public.published_pool_rates to anon, authenticated, service_role;

create view public.published_wh_service_rates with (security_barrier = true) as
select
  id, scope_key, version, plan_code, warehouse_code,
  rate_status,
  public.pricing_classify(coalesce(amount_minor, receiving_per_carton_minor, storage_per_pallet_month_minor), rate_status) as display_state,
  currency, unit, storage_unit, storage_unit_label, rounding_code,
  receiving_per_carton_minor, receiving_per_pallet_minor, checkin_per_carton_minor,
  count_per_item_minor, cycle_count_per_sku_minor, inbound_count_per_carton_minor,
  label_per_carton_minor, label_per_item_minor, barcode_per_unit_minor, relabel_per_unit_minor,
  inbound_pickup_base_minor, inbound_pickup_per_cbm_minor, inbound_pickup_per_kg_minor,
  storage_per_pallet_month_minor, storage_per_cbm_month_minor, storage_per_bin_day_minor,
  ageing_replace_day_threshold,
  pick_pack_first_minor, pick_pack_extra_minor, returns_per_item_minor,
  kitting_order_base_minor, kitting_per_component_minor,
  disposal_base_minor, disposal_per_unit_minor, disposal_per_kg_minor,
  min_monthly_minor,
  effective_from, effective_to, effective_timezone
from public.wh_service_rate_versions
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and org_id is null
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_wh_service_rates from public;
grant select on public.published_wh_service_rates to anon, authenticated, service_role;

create view public.published_wh_storage_age_tiers with (security_barrier = true) as
select
  id, scope_key, version, warehouse_code, plan_code,
  storage_unit, storage_unit_label,
  min_age_days, max_age_days, day_threshold_replaces_standard, rate_application_mode,
  rate_status,
  public.pricing_classify(coalesce(amount_minor, replacement_rate_minor), rate_status) as display_state,
  amount_minor, rate_bp, replacement_rate_minor, currency, unit, rounding_code,
  effective_from, effective_to, effective_timezone
from public.wh_storage_age_tiers
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and org_id is null
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_wh_storage_age_tiers from public;
grant select on public.published_wh_storage_age_tiers to anon, authenticated, service_role;

create view public.published_wh_storage_class_surcharges with (security_barrier = true) as
select
  id, scope_key, version, warehouse_code, plan_code, storage_class,
  storage_unit, storage_unit_label,
  rate_status,
  public.pricing_classify(coalesce(amount_minor, surcharge_per_pallet_month_minor, surcharge_per_cbm_month_minor, surcharge_per_cbm_day_minor), rate_status) as display_state,
  amount_minor, rate_bp, surcharge_per_pallet_month_minor, surcharge_per_cbm_month_minor, surcharge_per_cbm_day_minor,
  currency, unit, rounding_code,
  effective_from, effective_to, effective_timezone
from public.wh_storage_class_surcharges
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_wh_storage_class_surcharges from public;
grant select on public.published_wh_storage_class_surcharges to anon, authenticated, service_role;

create view public.published_wh_material_rates with (security_barrier = true) as
select
  id, scope_key, version, material_id, warehouse_code, material_code,
  rate_status,
  public.pricing_classify(amount_minor, rate_status) as display_state,
  amount_minor, currency, unit, rounding_code,
  effective_from, effective_to, effective_timezone
from public.wh_material_rate_versions
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_wh_material_rates from public;
grant select on public.published_wh_material_rates to anon, authenticated, service_role;

-- White-label customer shipping view (omits carrier_code / carrier_service_code / markup_bp / cost)
create view public.published_shipping_rates with (security_barrier = true) as
select
  id, scope_key, version, division_code, freight_mode, method, country, warehouse_code,
  rate_status,
  public.pricing_classify(amount_minor, rate_status) as display_state,
  amount_minor, per_step_minor, step_g, max_weight_g, volumetric_divisor,
  fuel_surcharge_bp, remote_area_fee_minor, dg_surcharge_minor, oversize_surcharge_minor, signature_fee_minor,
  days_min, days_max, currency, unit, rounding_code,
  effective_from, effective_to, effective_timezone
from public.shipping_rate_versions
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_shipping_rates from public;
grant select on public.published_shipping_rates to anon, authenticated, service_role;

create view public.published_shipping_peak_notices with (security_barrier = true) as
select
  id, division_code, country, method, freight_mode,
  start_at, end_at, effective_timezone, title, message, published
from public.shipping_peak_notices
where published = true
  and (end_at is null or end_at > now());

revoke all on public.published_shipping_peak_notices from public;
grant select on public.published_shipping_peak_notices to anon, authenticated, service_role;

create view public.published_insurance_rates with (security_barrier = true) as
select
  id, scope_key, version, insurance_scope, country, freight_mode,
  rate_status,
  public.pricing_classify(amount_minor, rate_status) as display_state,
  amount_minor, rate_bp, min_premium_minor, max_coverage_minor, deductible_bp,
  currency, unit, rounding_code,
  effective_from, effective_to, effective_timezone
from public.insurance_rate_versions
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_insurance_rates from public;
grant select on public.published_insurance_rates to anon, authenticated, service_role;

create view public.published_dropship_fees with (security_barrier = true) as
select
  id, scope_key, version, plan_code, country, warehouse_code,
  rate_status,
  public.pricing_classify(coalesce(amount_minor, pick_pack_first_minor), rate_status) as display_state,
  currency, unit, storage_unit, storage_unit_label, rounding_code,
  pick_pack_first_minor, pick_pack_extra_minor,
  standard_packaging_minor, protective_packaging_minor, branded_packaging_minor,
  insert_handling_minor, sticker_handling_minor, signature_handling_minor,
  return_handling_minor, storage_per_cbm_day_minor,
  protection_fee_bp, protection_fee_fixed_minor,
  store_integration_minor, onboarding_minor,
  weigh_tolerance_g, weigh_tolerance_pct, dispute_window_days,
  effective_from, effective_to, effective_timezone
from public.dropship_fee_versions
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_dropship_fees from public;
grant select on public.published_dropship_fees to anon, authenticated, service_role;

create view public.published_subscription_plans with (security_barrier = true) as
select
  v.id, v.scope_key, v.version, p.code as plan_code, p.name as plan_name, p.description,
  coalesce(v.service_scope, p.service_scope) as service_scope,
  v.billing_interval, v.country,
  v.rate_status,
  public.pricing_classify(v.amount_minor, v.rate_status) as display_state,
  v.amount_minor, v.annual_amount_minor, v.currency, v.unit, v.rounding_code,
  v.seats_limit, v.stores_limit, v.live_products_limit, v.imports_month_limit,
  v.orders_month_limit, v.ai_usage_limit, v.rfq_allowance_count, v.rfq_allowance_reset_period, v.trial_days,
  v.overage_seat_minor, v.overage_store_minor, v.overage_import_minor,
  v.overage_order_minor, v.overage_ai_unit_minor, v.overage_rfq_minor,
  v.features, p.sort_order,
  v.effective_from, v.effective_to, v.effective_timezone
from public.subscription_plan_versions v
join public.subscription_plans p on p.code = v.plan_code
where p.active = true
  and v.status = 'active'
  and v.published = true
  and v.customer_visible = true
  and v.rate_status <> 'INTERNAL_COST'
  and (v.effective_from is null or v.effective_from <= now())
  and (v.effective_to is null or v.effective_to > now());

revoke all on public.published_subscription_plans from public;
grant select on public.published_subscription_plans to anon, authenticated, service_role;

create view public.published_ad_placements with (security_barrier = true) as
select
  id, scope_key, version, placement_code, country,
  rate_status,
  public.pricing_classify(coalesce(amount_minor, min_cpc_minor), rate_status) as display_state,
  amount_minor, currency, unit, rounding_code,
  min_cpc_minor, max_cpc_minor, min_daily_budget_minor, max_daily_budget_minor,
  min_total_budget_minor, max_total_budget_minor,
  effective_from, effective_to, effective_timezone
from public.ad_placement_versions
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_ad_placements from public;
grant select on public.published_ad_placements to anon, authenticated, service_role;

create view public.published_promotions with (security_barrier = true) as
select
  id, scope_key, version, promo_code, service_code, division_code, plan_code, country,
  discount_kind, stackable, stack_group, min_order_minor,
  rate_status,
  public.pricing_classify(amount_minor, rate_status) as display_state,
  amount_minor, rate_bp, min_amount_minor, max_amount_minor,
  currency, unit, rounding_code,
  effective_from, effective_to, effective_timezone
from public.promotion_rules
where status = 'active'
  and published = true
  and customer_visible = true
  and rate_status <> 'INTERNAL_COST'
  and org_id is null
  and (effective_from is null or effective_from <= now())
  and (effective_to is null or effective_to > now());

revoke all on public.published_promotions from public;
grant select on public.published_promotions to anon, authenticated, service_role;

-- Org-scoped customer contract pricing RPC (NEVER exposes other orgs, INTERNAL_COST, unpublished, or margin floors)
create or replace function public.my_contract_pricing()
returns table (
  id uuid,
  scope_key text,
  version integer,
  org_id uuid,
  service_code text,
  plan_code text,
  warehouse_code text,
  country char(2),
  product_id uuid,
  division_code text,
  rate_status public.pricing_rate_status,
  display_state text,
  amount_minor bigint,
  rate_bp integer,
  discount_bp integer,
  min_amount_minor bigint,
  max_amount_minor bigint,
  min_monthly_minor bigint,
  currency char(3),
  unit text,
  rounding_code text,
  effective_from timestamptz,
  effective_to timestamptz,
  effective_timezone text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    c.id, c.scope_key, c.version, c.org_id, c.service_code, c.plan_code, c.warehouse_code,
    c.country, c.product_id, c.division_code, c.rate_status,
    public.pricing_classify(c.amount_minor, c.rate_status) as display_state,
    c.amount_minor, c.rate_bp, c.discount_bp, c.min_amount_minor, c.max_amount_minor, c.min_monthly_minor,
    c.currency, c.unit, c.rounding_code, c.effective_from, c.effective_to, c.effective_timezone
  from public.customer_contract_rates c
  where c.status = 'active'
    and c.published = true
    and c.customer_visible = true
    and c.rate_status <> 'INTERNAL_COST'
    and (c.effective_from is null or c.effective_from <= now())
    and (c.effective_to is null or c.effective_to > now())
    and c.org_id in (select public.my_org_ids());
$$;

revoke all on function public.my_contract_pricing() from public, anon;
grant execute on function public.my_contract_pricing() to authenticated, service_role;

-- Customer-safe generic published pricing RPC
create or replace function public.get_published_pricing(
  p_domain text,
  p_scope_key text default null,
  p_currency text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dom text := lower(btrim(coalesce(p_domain, '')));
  v_scope text := nullif(btrim(coalesce(p_scope_key, '')), '');
  v_cur text := nullif(upper(btrim(coalesce(p_currency, ''))), '');
  v_rows jsonb;
begin
  if v_cur is not null then
    perform public.pricing_currency_exponent(v_cur);
  end if;

  case v_dom
    when 'services' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.service_code, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_service_rates r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'turnkey' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.service_code, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_tk_service_rates r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'brand' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.scope_key), '[]'::jsonb) into v_rows
        from public.published_brand_rates r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'brand_methods' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.method_code, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_brand_method_rates r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'pools' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.scope_key), '[]'::jsonb) into v_rows
        from public.published_pool_rates r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'warehouse' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.plan_code, r.warehouse_code, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_wh_service_rates r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'warehouse_age_tiers' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.min_age_days, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_wh_storage_age_tiers r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'warehouse_storage_classes' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.storage_class, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_wh_storage_class_surcharges r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'warehouse_materials' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.material_code, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_wh_material_rates r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'shipping' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.country, r.method, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_shipping_rates r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'shipping_peak_notices' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.start_at desc), '[]'::jsonb) into v_rows
        from public.published_shipping_peak_notices r;
    when 'insurance' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.insurance_scope, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_insurance_rates r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'dropship' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.scope_key), '[]'::jsonb) into v_rows
        from public.published_dropship_fees r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'subscriptions' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.sort_order, r.plan_code), '[]'::jsonb) into v_rows
        from public.published_subscription_plans r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'advertising' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.placement_code, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_ad_placements r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    when 'promotions' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.promo_code, r.scope_key), '[]'::jsonb) into v_rows
        from public.published_promotions r
       where (v_scope is null or r.scope_key = v_scope) and (v_cur is null or r.currency = v_cur);
    else
      raise exception 'INVALID_DOMAIN: unknown published pricing domain %', p_domain;
  end case;

  return coalesce(v_rows, '[]'::jsonb);
end $$;

revoke all on function public.get_published_pricing(text, text, text) from public;
grant execute on function public.get_published_pricing(text, text, text) to anon, authenticated, service_role;

-- ───────────────────────── 7. Readiness Registry Evaluator & Source Mappings ─────────────────────────
create or replace function public._pricing_eval_source_row(
  p_source_table text,
  p_value_column text,
  p_status_column text,
  p_enabled_column text,
  p_version_column text,
  p_scope_col text,
  p_scope_val text
)
returns table (
  live_state text,
  pending_count integer,
  active_version_count integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_allowed_tables text[] := array[
    'commercial_rule_versions',
    'service_prices',
    'fee_versions',
    'wh_rate_versions',
    'shipping_rate_cards',
    'tk_services',
    'wh_materials',
    'ad_placements',
    'dropship_partner_rules',
    'payment_provider_settings',
    'payment_option_settings',
    'saas_plans',
    'dropship_plans',
    'dropship_products',
    'dropship_price_tiers',
    'price_tiers',
    'customer_credit_terms',
    'fx_rates',
    'dropship_fx_rates',
    'internal_charge_rules',
    'tk_stage_fee_rules',
    'dropship_pricing_rules',
    'wh_rate_plans',
    'service_rate_versions',
    'purchasing_commission_versions',
    'tk_service_versions',
    'tk_person_day_rates',
    'brand_rate_versions',
    'brand_method_rates',
    'pool_rate_versions',
    'wh_service_rate_versions',
    'wh_storage_age_tiers',
    'wh_storage_class_surcharges',
    'wh_material_rate_versions',
    'shipping_rate_versions',
    'shipping_remote_postcodes',
    'shipping_peak_surcharges',
    'insurance_rate_versions',
    'dropship_fee_versions',
    'ad_placement_versions',
    'partner_rule_versions',
    'subscription_plan_versions',
    'fx_rate_entries',
    'processor_cost_versions',
    'internal_charge_rule_versions',
    'customer_contract_rates',
    'promotion_rules',
    'charge_bound_rules',
    'operating_expenses'
  ];
  v_has_val boolean := false;
  v_has_status boolean := false;
  v_status_udt text;
  v_has_enabled boolean := false;
  v_has_rate_status boolean := false;
  v_has_effective boolean := false;
  v_has_created boolean := false;
  v_has_id boolean := false;
  v_has_scope boolean := false;
  v_where text := 'true';
  v_active_where text;
  v_order text := '';
  v_pending integer := 0;
  v_active_vers integer := 0;
  v_cnt_total integer := 0;
  v_cnt_enabled integer := 0;
  v_cnt_disabled integer := 0;
  v_cnt_quote_req integer := 0;
  v_cnt_unset integer := 0;
  v_cnt_free integer := 0;
  v_cnt_pos integer := 0;
  v_state text := 'unconfigured';
  v_sql text;
  v_latest_state text;
begin
  if p_source_table is null or (
    not (p_source_table = any(v_allowed_tables))
    and not exists (select 1 from public.pricing_governed_tables gt where gt.table_name = p_source_table)
  ) then
    live_state := 'unconfigured';
    pending_count := 0;
    active_version_count := 0;
    return next;
    return;
  end if;

  if to_regclass(format('public.%I', p_source_table)) is null then
    live_state := 'unconfigured';
    pending_count := 0;
    active_version_count := 0;
    return next;
    return;
  end if;

  if p_value_column is not null then
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = p_source_table and column_name = p_value_column
    ) into v_has_val;
    if not v_has_val then
      live_state := 'unconfigured'; pending_count := 0; active_version_count := 0; return next; return;
    end if;
  end if;

  if p_status_column is not null then
    select c.udt_name into v_status_udt
      from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = p_source_table and c.column_name = p_status_column;
    v_has_status := (v_status_udt is not null);
  end if;

  if p_enabled_column is not null then
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = p_source_table and column_name = p_enabled_column and udt_name = 'bool'
    ) into v_has_enabled;
  end if;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'rate_status' and udt_name = 'pricing_rate_status'
  ) into v_has_rate_status;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'effective_from'
  ) into v_has_effective;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'created_at'
  ) into v_has_created;

  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = p_source_table and column_name = 'id'
  ) into v_has_id;

  if p_scope_col is not null and p_scope_val is not null then
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = p_source_table and column_name = p_scope_col
    ) into v_has_scope;
    if v_has_scope then
      v_where := format('%I::text = $1', p_scope_col);
    end if;
  end if;

  if v_has_status then
    if v_has_scope then
      execute format(
        'select count(*)::int from public.%I where %s and %I::text in (''draft'',''submitted'',''pending_approval'',''approved'',''scheduled'',''pending'')',
        p_source_table, v_where, p_status_column
      ) into v_pending using p_scope_val;
    else
      execute format(
        'select count(*)::int from public.%I where %s and %I::text in (''draft'',''submitted'',''pending_approval'',''approved'',''scheduled'',''pending'')',
        p_source_table, v_where, p_status_column
      ) into v_pending;
    end if;
  end if;

  if p_version_column is not null then
    if v_has_status then
      if v_has_scope then
        execute format(
          'select count(*)::int from public.%I where %s and %I::text = ''active''',
          p_source_table, v_where, p_status_column
        ) into v_active_vers using p_scope_val;
      else
        execute format(
          'select count(*)::int from public.%I where %s and %I::text = ''active''',
          p_source_table, v_where, p_status_column
        ) into v_active_vers;
      end if;
    elsif v_has_enabled then
      if v_has_scope then
        execute format(
          'select count(*)::int from public.%I where %s and %I = true',
          p_source_table, v_where, p_enabled_column
        ) into v_active_vers using p_scope_val;
      else
        execute format(
          'select count(*)::int from public.%I where %s and %I = true',
          p_source_table, v_where, p_enabled_column
        ) into v_active_vers;
      end if;
    end if;
  end if;

  v_active_where := v_where;
  if v_has_status then
    v_active_where := v_active_where || format(' and %I::text = ''active''', p_status_column);
  end if;
  if v_has_effective then
    v_active_where := v_active_where || ' and (effective_from is null or effective_from <= now())';
  end if;

  if p_source_table = 'service_prices' and v_has_val and v_has_effective and v_has_scope then
    if v_has_scope and exists (select 1 from public.services sv where sv.code = p_scope_val and sv.active = false) then
      live_state := 'disabled';
      pending_count := v_pending;
      active_version_count := v_active_vers;
      return next;
      return;
    end if;
    v_order := 'order by effective_from desc' || case when v_has_created then ', created_at desc' else '' end || case when v_has_id then ', id desc' else '' end;
    v_sql := format(
      'select case when %I is null then ''unconfigured'' when %I = 0 then ''explicitly_free'' else ''configured'' end from public.%I where %s %s limit 1',
      p_value_column, p_value_column, p_source_table, v_active_where, v_order
    );
    if v_has_scope then
      execute v_sql into v_latest_state using p_scope_val;
    else
      execute v_sql into v_latest_state;
    end if;
    v_state := coalesce(v_latest_state, 'unconfigured');
    live_state := v_state;
    pending_count := v_pending;
    active_version_count := v_active_vers;
    return next;
    return;
  end if;

  v_sql := format(
    'select '
    'count(*)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int, '
    'count(*) filter (where %s)::int '
    'from public.%I where %s',
    case when v_has_enabled then format('%I = true', p_enabled_column) else 'true' end,
    case
      when v_has_rate_status and v_has_enabled then format('(rate_status = ''DISABLED'' or %I = false)', p_enabled_column)
      when v_has_rate_status then 'rate_status = ''DISABLED'''
      when v_has_enabled then format('%I = false', p_enabled_column)
      else 'false'
    end,
    case when v_has_rate_status then 'rate_status = ''QUOTE_REQUIRED''' else 'false' end,
    case
      when v_has_val and v_has_rate_status then format('(%I is null and rate_status = ''UNSET'') or (%I is null and rate_status not in (''DISABLED'',''QUOTE_REQUIRED'',''INCLUDED'',''TIERED'',''PASS_THROUGH''))', p_value_column, p_value_column)
      when v_has_val then format('%I is null', p_value_column)
      else 'true'
    end,
    case
      when v_has_val and v_has_rate_status and v_has_enabled then format('%I = true and rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I = 0', p_enabled_column, p_value_column)
      when v_has_val and v_has_rate_status then format('rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I = 0', p_value_column)
      when v_has_val and v_has_enabled then format('%I = true and %I = 0', p_enabled_column, p_value_column)
      when v_has_val then format('%I = 0', p_value_column)
      else 'false'
    end,
    case
      when v_has_val and v_has_rate_status and v_has_enabled then format('%I = true and rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I > 0', p_enabled_column, p_value_column)
      when v_has_val and v_has_rate_status then format('rate_status not in (''DISABLED'',''QUOTE_REQUIRED'') and %I > 0', p_value_column)
      when v_has_val and v_has_enabled then format('%I = true and %I > 0', p_enabled_column, p_value_column)
      when v_has_val then format('%I > 0', p_value_column)
      when v_has_rate_status then 'rate_status in (''INCLUDED'',''TIERED'',''PASS_THROUGH'')'
      else 'false'
    end,
    p_source_table,
    v_active_where
  );

  if v_has_scope then
    execute v_sql
      into v_cnt_total, v_cnt_enabled, v_cnt_disabled, v_cnt_quote_req, v_cnt_unset, v_cnt_free, v_cnt_pos
      using p_scope_val;
  else
    execute v_sql
      into v_cnt_total, v_cnt_enabled, v_cnt_disabled, v_cnt_quote_req, v_cnt_unset, v_cnt_free, v_cnt_pos;
  end if;

  if v_cnt_total = 0 then
    v_state := 'unconfigured';
  elsif v_cnt_pos > 0 then
    v_state := 'configured';
  elsif v_cnt_free > 0 then
    v_state := 'explicitly_free';
  elsif v_cnt_quote_req > 0 then
    v_state := 'quote_required';
  elsif v_cnt_disabled > 0 and v_cnt_enabled = 0 then
    v_state := 'disabled';
  else
    v_state := 'unconfigured';
  end if;

  live_state := v_state;
  pending_count := v_pending;
  active_version_count := v_active_vers;
  return next;
end $$;

revoke all on function public._pricing_eval_source_row(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public._pricing_eval_source_row(text, text, text, text, text, text, text) to service_role;

-- Link newly added W2 typed tables in pricing_registry_sources so readiness counts track them live
insert into public.pricing_registry_sources (registry_id, source_table, value_column, status_column, enabled_column, version_column, scope_filter_col, scope_filter_val, notes)
select r.id, m.src_tbl, m.val_col, 'status', null, 'version', m.sc_col, m.sc_val, m.note_txt
  from public.pricing_registry r
  join (
    values
      ('01a-rfq-fee', 'service_rate_versions', 'amount_minor', 'service_code', 'rfq', 'W2 governed service rate'),
      ('01c-rfq-trial-allowance', 'service_rate_versions', 'trial_allowance_lifetime', 'service_code', 'rfq', 'W2 RFQ lifetime trial allowance'),
      ('01d-rfq-priority', 'service_rate_versions', 'priority_surcharge_minor', 'service_code', 'rfq', 'W2 RFQ priority surcharge'),
      ('01e-rfq-standard-vs-special', 'service_rate_versions', 'special_line_minor', 'service_code', 'rfq', 'W2 RFQ special line fee'),
      ('02-purchasing-commission', 'purchasing_commission_versions', 'rate_bp', null, null, 'W2 governed purchasing commission'),
      ('04a-sample-service-request', 'service_rate_versions', 'amount_minor', 'service_code', 'sample', 'W2 governed sample rate'),
      ('05a-qc-service-request', 'service_rate_versions', 'amount_minor', 'service_code', 'qc', 'W2 governed QC rate'),
      ('06a-factory-audit-service', 'service_rate_versions', 'amount_minor', 'service_code', 'factory_audit', 'W2 governed audit rate'),
      ('07a-certification-check-service', 'service_rate_versions', 'amount_minor', 'service_code', 'certification', 'W2 governed certification rate'),
      ('08-media-service', 'service_rate_versions', 'package_minor', 'service_code', 'media', 'W2 governed media rate'),
      ('11a', 'brand_rate_versions', 'artwork_package_minor', null, null, 'W2 MMB artwork package rate'),
      ('11b', 'brand_rate_versions', 'extra_revision_minor', null, null, 'W2 MMB extra revision fee'),
      ('12a', 'brand_method_rates', 'per_unit_minor', null, null, 'W2 MMB method branding rates'),
      ('13c', 'brand_rate_versions', 'custom_packaging_unit_minor', null, null, 'W2 MMB custom packaging rate'),
      ('13e', 'brand_rate_versions', 'pack_labour_unit_minor', null, null, 'W2 MMB custom pack labour'),
      ('14a', 'pool_rate_versions', 'deposit_bp', null, null, 'W2 pool deposit/balance rules'),
      ('16.2-consultation', 'tk_service_versions', 'amount_minor', 'service_code', 'consultation', 'W2 TK consultation rate'),
      ('17.1-design-phase-fee', 'tk_service_versions', 'amount_minor', 'service_code', 'layout_drawing', 'W2 TK design phase rate'),
      ('18.1-process-qc', 'tk_service_versions', 'amount_minor', 'service_code', 'process_qc', 'W2 TK process QC rate'),
      ('21.6-person-day-expenses', 'tk_person_day_rates', 'amount_minor', null, null, 'W2 TK person-day rates'),
      ('22b', 'wh_service_rate_versions', 'receiving_per_pallet_minor', null, null, 'W2 3PL receiving per pallet'),
      ('29', 'wh_service_rate_versions', 'count_per_item_minor', null, null, 'W2 3PL counting fee'),
      ('30', 'wh_service_rate_versions', 'label_per_item_minor', null, null, 'W2 3PL label fee'),
      ('31', 'wh_service_rate_versions', 'inbound_pickup_base_minor', null, null, 'W2 3PL inbound pickup'),
      ('32', 'wh_storage_age_tiers', 'rate_bp', null, null, 'W2 3PL storage ageing tiers'),
      ('33', 'wh_storage_class_surcharges', 'surcharge_per_pallet_month_minor', null, null, 'W2 3PL special storage surcharges'),
      ('34', 'wh_material_rate_versions', 'amount_minor', null, null, 'W2 3PL governed material rates'),
      ('35', 'wh_service_rate_versions', 'kitting_order_base_minor', null, null, 'W2 3PL kitting rates'),
      ('36', 'wh_service_rate_versions', 'disposal_base_minor', null, null, 'W2 3PL disposal rates'),
      ('37.2 B2B/Turnkey/3PL freight markup', 'shipping_rate_versions', 'freight_markup_bp', null, null, 'W2 governed freight markup'),
      ('38.2 Remote-area surcharge', 'shipping_remote_postcodes', 'amount_minor', null, null, 'W2 remote postcode surcharges'),
      ('38.3 Peak / seasonal surcharge & notice', 'shipping_peak_surcharges', 'amount_minor', null, null, 'W2 peak surcharges & notices'),
      ('38.4 Signature / DG / oversize surcharges', 'shipping_rate_versions', 'dg_surcharge_minor', null, null, 'W2 DG/oversize/signature surcharges'),
      ('39.2 Billable shipping document fees', 'service_rate_versions', 'amount_minor', 'service_code', 'doc_coo', 'W2 billable shipping doc fees'),
      ('41.1 Dropship shipping insurance', 'insurance_rate_versions', 'rate_bp', 'insurance_scope', 'dropship', 'W2 DS insurance rate'),
      ('41.2 B2B/Turnkey/3PL cargo insurance', 'insurance_rate_versions', 'rate_bp', 'insurance_scope', 'freight', 'W2 cargo insurance rate'),
      ('43.2', 'dropship_fee_versions', 'protective_packaging_minor', null, null, 'W2 DS split packaging'),
      ('44.1', 'dropship_fee_versions', 'protection_fee_bp', null, null, 'W2 DS payment protection fee'),
      ('47.1', 'subscription_plan_versions', 'amount_minor', 'service_scope', 'dropship', 'W2 unified DS plan versions'),
      ('47.3', 'subscription_plan_versions', 'rfq_allowance_count', 'service_scope', 'dropship', 'W2 plan RFQ allowance'),
      ('53.1', 'subscription_plan_versions', 'amount_minor', 'service_scope', 'platform', 'W2 unified SaaS plan versions'),
      ('52.1', 'ad_placement_versions', 'min_cpc_minor', null, null, 'W2 governed ad placements'),
      ('54.1', 'processor_cost_versions', 'rate_bp', null, null, 'W2 processor INTERNAL_COST rules'),
      ('54.5', 'fx_rate_entries', 'exchange_rate', null, null, 'W2 governed FX entries'),
      ('57.1', 'partner_rule_versions', 'rate_bp', null, null, 'W2 governed partner rules'),
      ('interdivision_transfer_pricing', 'internal_charge_rule_versions', 'rate_bp', null, null, 'W2 governed internal transfer rules')
  ) as m(sub_id, src_tbl, val_col, sc_col, sc_val, note_txt)
    on r.sub_id = m.sub_id
on conflict do nothing;
