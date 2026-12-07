-- 334 · Pricing v2 · Operating Expenses & Profitability / Break-Even Engine
--
-- Scope:
--   1. `operating_expenses` table: configurable fixed-expense fields (`category`, `period` daily/monthly,
--      `amount_minor` NULLABLE, `currency`, `effective_from`, `effective_to`, `department_scope`, `cost_centre`,
--      `period_month`), NO rows seeded, all NULL = unknown, strictly `INTERNAL_COST` & unpublishable,
--      registered in `pricing_governed_tables` and protected by `guard_pricing_governed_version()` (maker-checker + rollback).
--   2. `pricing_profitability_report(p_from, p_to, p_scope jsonb)` (staff finance only):
--      Extends `cc_report()` (M305) & `division_report()` (M312) ledger/order/cost data:
--      - Daily contribution, monthly contribution
--      - Department-wise revenue, direct variable costs, gross profit, contribution margin
--      - Fixed operating expenses, break-even sales, remaining break-even amount,
--        required daily order volume, projected month-end operating profit
--      - Customer profitability, product profitability, shipping lane profitability (origin/destination/service)
--      - Estimated vs actual cost separation
--      - Unknown cost inputs => metric returns JSON null + status `'unknown'` (NEVER a false profit);
--        missing cost sources report `'cost source missing'` per line.
--   3. Loss-making quote flag (`pricing_check_quote_loss_flag`) using existing approval policy hooks (`staff_approvals` /
--      `commercial_rule_versions.sourcing_min_margin_bp`) — flag only, never modifies or blocks approvals.
--   4. Zero operating-expense or commercial values in code, migrations, seeds, or logs.
--
-- Down: docs/pricing-v2/wip/20261101000334_pv2_profitability.down.sql

-- ── 1. Governed operating_expenses table (0 rows seeded; NULL = unknown; strictly INTERNAL_COST) ────────────────
create table if not exists public.operating_expenses (
  id uuid primary key default gen_random_uuid(),
  scope_key text not null default 'default',
  version integer not null check (version > 0),
  status text not null default 'draft' check (
    status in ('draft', 'submitted', 'approved', 'scheduled', 'active', 'superseded', 'rejected', 'withdrawn', 'cancelled')
  ),
  rate_status public.pricing_rate_status not null default 'INTERNAL_COST' check (rate_status = 'INTERNAL_COST'),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  customer_visible boolean not null default false check (customer_visible = false),
  published boolean not null default false check (published = false),
  effective_from timestamptz null,
  effective_to timestamptz null,
  effective_timezone text not null default 'UTC',
  superseded_at timestamptz null,
  supersedes_version_id uuid null references public.operating_expenses(id),
  rollback_of_version_id uuid null references public.operating_expenses(id),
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

  -- Configurable fixed-expense attributes (NULL amount_minor => unknown; never prefilled)
  category text not null default 'other' check (btrim(category) <> '' and length(btrim(category)) <= 80),
  period text not null default 'monthly' check (period in ('daily', 'monthly')),
  period_month date null,
  amount_minor bigint null check (amount_minor is null or amount_minor >= 0),
  department_scope text null check (
    department_scope is null
    or department_scope in ('ALL', 'SRC', 'MMB', 'POOL', 'TK', '3PL', 'SHIP', 'DS', 'ADS', 'SAAS', 'WALLET')
  ),
  cost_centre text null check (
    cost_centre is null
    or cost_centre in ('dropshipping', 'warehousing', 'shipping', 'shared')
  ),

  constraint operating_expenses_scope_ver_uniq unique (scope_key, version),
  constraint operating_expenses_effective_window check (effective_to is null or effective_from is null or effective_to > effective_from),
  constraint operating_expenses_two_person check (
    approved_by is null or approved_by <> proposed_by
    or (approval_kind in ('owner_override', 'rollback_restore') and override_reason is not null)
  ),
  constraint operating_expenses_override_shape check (
    (approval_kind in ('owner_override', 'rollback_restore')) = (override_reason is not null)
  )
);

create unique index if not exists operating_expenses_one_active_idx
  on public.operating_expenses (scope_key) where status = 'active';
create index if not exists operating_expenses_scheduled_idx
  on public.operating_expenses (effective_from) where status = 'scheduled';
create index if not exists operating_expenses_scope_idx
  on public.operating_expenses (status, department_scope, cost_centre, period_month);

alter table public.operating_expenses enable row level security;
revoke all on table public.operating_expenses from public, anon, authenticated;
grant all on table public.operating_expenses to service_role;
grant select on table public.operating_expenses to authenticated;

drop policy if exists operating_expenses_staff_read on public.operating_expenses;
create policy operating_expenses_staff_read on public.operating_expenses
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (public.can('finance', 'view') or public.can('pricing', 'view') or public.is_admin())
  );

drop trigger if exists trg_guard_operating_expenses on public.operating_expenses;
create trigger trg_guard_operating_expenses
  before update or delete on public.operating_expenses
  for each row execute function public.guard_pricing_governed_version();

insert into public.pricing_governed_tables (table_name, impact_domain)
values ('operating_expenses', 'finance')
on conflict (table_name) do nothing;

-- ── 2. Loss-making quote flag helpers (flag only via existing approval policy hooks; never alters approvals) ──
create or replace function public._pricing_eval_quote_loss_flag(
  p_quote_type text,
  p_quote_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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

  select sourcing_min_margin_bp
    into v_min_margin_bp
    from public.commercial_rule_versions
   where status = 'active'
   order by effective_from desc nulls last, version desc
   limit 1;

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
end $$;

revoke all on function public._pricing_eval_quote_loss_flag(text, uuid) from public, anon, authenticated;
grant execute on function public._pricing_eval_quote_loss_flag(text, uuid) to service_role;

create or replace function public.pricing_check_quote_loss_flag(
  p_quote_type text,
  p_quote_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_res jsonb;
begin
  if v_uid is not null and not (
    public.is_staff()
    and not public.distributor_restricted()
    and (public.can('finance', 'view') or public.can('pricing', 'view') or public.can('orders', 'view') or public.is_admin())
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  v_res := public._pricing_eval_quote_loss_flag(p_quote_type, p_quote_id);

  if coalesce((v_res ->> 'flagged')::boolean, false) and (v_res ->> 'flag_kind') in ('loss_making', 'below_min_margin') then
    perform public.write_audit(
      'pricing.quote_margin_flagged',
      v_res ->> 'quote_type',
      p_quote_id::text,
      jsonb_build_object(
        'quote_code', v_res ->> 'quote_code',
        'org_id', v_res ->> 'org_id',
        'flag_kind', v_res ->> 'flag_kind',
        'approval_hook', 'staff_approvals',
        'has_approval', (v_res ->> 'existing_approval_id') is not null,
        'approval_status', v_res ->> 'existing_approval_status'
      )
    );
  end if;

  return v_res;
end $$;

revoke all on function public.pricing_check_quote_loss_flag(text, uuid) from public, anon;
grant execute on function public.pricing_check_quote_loss_flag(text, uuid) to authenticated, service_role;

-- ── 3. Profitability & Break-Even Engine: pricing_profitability_report ─────────────────────────────────────────
create or replace function public.pricing_profitability_report(
  p_from date default null,
  p_to date default null,
  p_scope jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_scope jsonb := coalesce(p_scope, '{}'::jsonb);
  v_dept_filter text := nullif(upper(btrim(coalesce(v_scope ->> 'department', v_scope ->> 'division_code', ''))), '');
  v_cc_filter text := nullif(lower(btrim(coalesce(v_scope ->> 'cost_centre', ''))), '');
  v_org_filter uuid := nullif(btrim(coalesce(v_scope ->> 'org_id', '')), '')::uuid;
  v_cur text := upper(btrim(coalesce(nullif(v_scope ->> 'currency', ''), public.current_platform_currency())));
  v_include_test boolean := coalesce((v_scope ->> 'include_test')::boolean, false);

  v_from_date date := coalesce(p_from, date_trunc('month', now() at time zone 'UTC')::date);
  v_to_date date := coalesce(p_to, (now() at time zone 'UTC')::date);
  v_from_ts timestamptz;
  v_to_ts timestamptz;

  v_as_of_date date;
  v_month_start date;
  v_month_end date;
  v_month_start_ts timestamptz;
  v_month_end_ts timestamptz;
  v_days_in_month integer;
  v_elapsed_days integer;
  v_remaining_days integer;

  -- Summary aggregates
  v_rev_minor bigint := 0;
  v_goods_cogs_minor bigint := 0;
  v_actual_var_cost_minor bigint := 0;
  v_est_var_cost_minor bigint := 0;
  v_direct_var_cost_minor bigint := 0;
  v_gross_profit_minor bigint := null;
  v_contribution_minor bigint := null;
  v_contribution_margin numeric(24,8) := null;
  v_contribution_margin_bp integer := null;

  v_unknown_cost_count integer := 0;
  v_estimated_cost_count integer := 0;
  v_actual_cost_count integer := 0;
  v_order_count integer := 0;

  v_goods_cost_complete boolean := true;
  v_all_cost_complete boolean := true;
  v_has_estimated boolean := false;
  v_profit_status text := 'known';
  v_cost_source_status text := 'complete';

  -- MTD for break-even / projections
  v_mtd_rev_minor bigint := 0;
  v_mtd_var_cost_minor bigint := 0;
  v_mtd_contribution_minor bigint := null;
  v_mtd_order_count integer := 0;
  v_mtd_unknown_count integer := 0;

  -- Opex & Break-even
  v_opex_row_count integer := 0;
  v_opex_null_count integer := 0;
  v_fixed_opex_minor bigint := null;
  v_opex_status text := 'unknown';
  v_break_even_sales_minor bigint := null;
  v_break_even_status text := 'unknown';
  v_remaining_break_even_minor bigint := null;
  v_required_daily_order_volume bigint := null;
  v_required_daily_volume_status text := 'unknown';
  v_projected_month_end_op_profit_minor bigint := null;
  v_projected_op_profit_status text := 'unknown';
  v_avg_contrib_per_order numeric(24,8);

  -- Breakdown JSON payloads
  v_daily jsonb := '[]'::jsonb;
  v_monthly jsonb := '[]'::jsonb;
  v_by_department jsonb := '[]'::jsonb;
  v_by_cost_centre jsonb := '[]'::jsonb;
  v_by_customer jsonb := '[]'::jsonb;
  v_by_product jsonb := '[]'::jsonb;
  v_by_lane jsonb := '[]'::jsonb;
  v_missing_sources jsonb := '[]'::jsonb;
  v_loss_quotes jsonb := '[]'::jsonb;
  v_cc_base jsonb;
begin
  if v_uid is not null and not (
    public.is_staff()
    and not public.distributor_restricted()
    and public.can('finance', 'view')
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  perform public.pricing_currency_exponent(v_cur);

  if v_to_date < v_from_date then
    raise exception 'INVALID_DATE_RANGE: p_to must be >= p_from' using errcode = 'P0001';
  end if;

  v_from_ts := v_from_date::timestamptz;
  v_to_ts := (v_to_date + 1)::timestamptz;

  v_as_of_date := coalesce(nullif(btrim(coalesce(v_scope ->> 'as_of_date', '')), '')::date, v_to_date);
  v_month_start := date_trunc('month', v_as_of_date)::date;
  v_month_end := (date_trunc('month', v_as_of_date) + interval '1 month' - interval '1 day')::date;
  v_month_start_ts := v_month_start::timestamptz;
  v_month_end_ts := (v_month_end + 1)::timestamptz;
  v_days_in_month := (v_month_end - v_month_start) + 1;
  v_elapsed_days := greatest(1, least(v_as_of_date, v_month_end) - v_month_start + 1);
  v_remaining_days := greatest(0, v_month_end - least(v_as_of_date, v_month_end));

  -- Reuse M305 cc_report() snapshot for cost-centre alignment
  v_cc_base := public.cc_report(v_from_date, v_to_date);

  -- Build unified transaction & ledger fact set in temp CTEs per query section
  -- Summary + cost completeness across all facts in [v_from_ts, v_to_ts)
  with ds_facts as (
    select
      so.id as ref_id,
      'store_order'::text as ref_type,
      so.org_id,
      'DS'::text as department,
      'dropshipping'::text as cost_centre,
      so.created_at as tx_at,
      public.convert_amount(coalesce(so.subtotal_cents, greatest(0::bigint, coalesce(so.total_cents, 0) - coalesce(so.vat_cents, 0))), 'USD', v_cur)::bigint as rev_minor,
      public.convert_amount(coalesce(so.product_cents, 0), 'USD', v_cur)::bigint as goods_rev_minor,
      public.convert_amount(coalesce(so.processing_cents, 0), 'USD', v_cur)::bigint as wh_rev_minor,
      public.convert_amount(coalesce(so.shipping_cents, 0), 'USD', v_cur)::bigint as ship_rev_minor,
      case
        when oc.store_order_id is null or oc.goods_cost_basis in ('none', 'mixed') then null::bigint
        else public.convert_amount(oc.goods_cost_cents, 'USD', v_cur)::bigint
      end as goods_cogs_minor,
      case
        when oc.store_order_id is null or oc.goods_cost_basis in ('none', 'mixed') then true
        else false
      end as goods_unknown,
      case
        when oc.store_order_id is not null and oc.goods_cost_basis = 'supplier_cost' then true
        else false
      end as goods_estimated,
      case
        when so.fulfilment_mode = 'buyer_collects' then 0::bigint
        when exists (
          select 1 from public.ledger_entries le
          join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier'
          join public.journals j on j.id = le.journal_id
          where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false)
        ) then public.convert_amount(coalesce((
          select sum(le.debit_cents - le.credit_cents)::bigint
            from public.ledger_entries le
            join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier'
            join public.journals j on j.id = le.journal_id
           where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false)
        ), 0), 'USD', v_cur)::bigint
        when oc.store_order_id is not null and (oc.shipping_cost_cents > 0 or oc.shipping_rate_card_id is not null) then
          public.convert_amount(oc.shipping_cost_cents, 'USD', v_cur)::bigint
        else null::bigint
      end as carrier_cost_minor,
      case
        when so.fulfilment_mode = 'buyer_collects' then false
        when exists (
          select 1 from public.ledger_entries le
          join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier'
          join public.journals j on j.id = le.journal_id
          where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false)
        ) then false
        when oc.store_order_id is not null and (oc.shipping_cost_cents > 0 or oc.shipping_rate_card_id is not null) then false
        else true
      end as carrier_unknown,
      case
        when so.fulfilment_mode <> 'buyer_collects'
             and oc.store_order_id is not null
             and (oc.shipping_cost_cents > 0 or oc.shipping_rate_card_id is not null)
             and not exists (
               select 1 from public.ledger_entries le
               join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier'
               join public.journals j on j.id = le.journal_id
               where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false)
             )
        then true
        else false
      end as carrier_estimated,
      coalesce(so.fulfilment_mode, 'octopus_ships') as fulfilment_mode,
      so.destination_country::text as dest_country,
      coalesce(so.shipping_method, 'unknown')::text as ship_service,
      coalesce(rc.carrier_code, case when so.fulfilment_mode = 'buyer_collects' then 'buyer_collects' else 'unassigned' end)::text as carrier_code
    from public.store_orders so
    left join public.ds_order_costs oc on oc.store_order_id = so.id
    left join public.shipping_rate_cards rc on rc.id = coalesce(oc.shipping_rate_card_id, so.shipping_rate_card_id)
    where (v_include_test or not coalesce(so.is_test, false))
      and so.cancelled_at is null
      and so.payment_state in ('paid', 'held')
      and (v_org_filter is null or so.org_id = v_org_filter)
  ),
  b2b_facts as (
    select
      o.id as ref_id,
      'order'::text as ref_type,
      o.org_id,
      coalesce((select upper(d.code) from public.divisions d where d.id = o.division_id), 'SRC') as department,
      case when o.shipping_cents > 0 then 'shipping' else 'dropshipping' end as cost_centre,
      o.created_at as tx_at,
      public.convert_amount(coalesce(o.subtotal_cents, greatest(0::bigint, o.total_cents - coalesce(o.vat_cents, 0))), trim(o.currency), v_cur)::bigint as rev_minor,
      case
        when o.supplier_cost_minor is not null then public.convert_amount(o.supplier_cost_minor, trim(o.currency), v_cur)::bigint
        when q.supplier_cost_minor is not null then public.convert_amount(q.supplier_cost_minor::bigint * o.quantity::bigint, trim(q.currency), v_cur)::bigint
        else null::bigint
      end as goods_cogs_minor,
      (o.supplier_cost_minor is null and q.supplier_cost_minor is null) as goods_unknown,
      (o.supplier_cost_minor is null and q.supplier_cost_minor is not null) as goods_estimated,
      case
        when upper(coalesce(o.incoterm, '')) = 'EXW' or coalesce(o.shipping_cents, 0) = 0 then
          coalesce((select sum(public.convert_amount(s.rate_cents, trim(s.currency), v_cur))::bigint from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false))), 0::bigint)
        when exists (select 1 from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false))) then
          (select sum(public.convert_amount(s.rate_cents, trim(s.currency), v_cur))::bigint from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false)))
        else null::bigint
      end as carrier_cost_minor,
      (
        upper(coalesce(o.incoterm, '')) <> 'EXW'
        and coalesce(o.shipping_cents, 0) > 0
        and not exists (select 1 from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false)))
      ) as carrier_unknown,
      false as carrier_estimated,
      public.convert_amount(coalesce(o.shipping_cents, 0), trim(o.currency), v_cur)::bigint as ship_rev_minor,
      r.destination_country::text as dest_country,
      coalesce(o.incoterm, 'FOB')::text as ship_service
    from public.orders o
    left join public.quotes q on q.id = o.quote_id
    left join public.rfqs r on r.id = o.rfq_id
    where (v_include_test or not coalesce(o.is_seed, false))
      and o.status <> 'cancelled'
      and o.total_cents > 0
      and (o.paid_cents > 0 or o.status in ('confirmed', 'in_production', 'qc', 'balance_pending', 'balance_paid', 'ready_to_ship', 'shipped', 'delivered', 'closed'))
      and (v_org_filter is null or o.org_id = v_org_filter)
  ),
  other_rev_facts as (
    -- Non-order / non-store_order captured revenue streams (service_fees, rfq_fees, ads, saas, 3pl wh_invoices, late_fees, fx)
    select
      le.id as ref_id,
      coalesce(j.ref_type, 'ledger')::text as ref_type,
      coalesce(le.org_id, (
        case
          when j.ref_type = 'document' then (select d.org_id from public.documents d where d.id = j.ref_id)
          when j.ref_type = 'billable_event' then (select be.org_id from public.billable_events be where be.id = j.ref_id)
          when j.ref_type = 'rfq' then (select rq.org_id from public.rfqs rq where rq.id = j.ref_id)
          when j.ref_type = 'service_request' then (select sr.org_id from public.service_requests sr where sr.id = j.ref_id)
        end
      )) as org_id,
      case
        when j.report_line = 'advertising' or la.code like 'rev:ads%' then 'ADS'
        when la.code like 'rev:saas%' then 'SAAS'
        when la.code like 'rev:warehouse%' then '3PL'
        when j.division_id is not null then public._leakage_dept_from_division(j.division_id, 'PLATFORM')
        else 'PLATFORM'
      end as department,
      le.cost_centre,
      j.created_at as tx_at,
      public.convert_amount((le.credit_cents - le.debit_cents)::bigint, trim(la.currency), v_cur)::bigint as rev_minor,
      la.code as acct_code,
      (la.code like 'rev:warehouse%') as needs_wh_cost
    from public.ledger_entries le
    join public.ledger_accounts la on la.id = le.account_id and la.kind = 'revenue'
    join public.journals j on j.id = le.journal_id
    where (v_include_test or not coalesce(j.is_seed, false))
      and coalesce(j.idempotency_key, '') !~ '^(pi|poolpi|doc-ar|doc-void|poolcancel-ar|poolcancel-refund|pooldefault|escrow-pi-rev|cc):'
      and coalesce(j.ref_type, '') not in ('store_order', 'order', 'wallet_hold')
      and (le.credit_cents - le.debit_cents) <> 0
      and (v_org_filter is null or le.org_id = v_org_filter)
  ),
  standalone_exp_facts as (
    -- Direct variable expenses not already captured via ds_order_costs or b2b shipments:
    -- exp:warehouse:*, exp:processor_fees, exp:bank_fees, exp:partner_commission, exp:refunds, and cc_cost exp:shipping:carrier
    select
      le.id as ref_id,
      coalesce(j.ref_type, 'ledger')::text as ref_type,
      le.org_id,
      case
        when la.code like 'exp:warehouse%' then '3PL'
        when la.code like 'exp:shipping%' then 'SHIP'
        when la.code like 'exp:partner_commission%' then 'DS'
        when j.division_id is not null then public._leakage_dept_from_division(j.division_id, 'PLATFORM')
        else 'PLATFORM'
      end as department,
      le.cost_centre,
      j.created_at as tx_at,
      public.convert_amount((le.debit_cents - le.credit_cents)::bigint, trim(la.currency), v_cur)::bigint as cost_minor,
      la.code as acct_code
    from public.ledger_entries le
    join public.ledger_accounts la on la.id = le.account_id and la.kind = 'expense'
    join public.journals j on j.id = le.journal_id
    where (v_include_test or not coalesce(j.is_seed, false))
      and (
        la.code like 'exp:warehouse:%'
        or la.code in ('exp:processor_fees', 'exp:bank_fees', 'exp:partner_commission', 'exp:refunds')
        or (la.code = 'exp:shipping:carrier' and coalesce(j.ref_type, '') <> 'store_order' and coalesce(j.idempotency_key, '') !~ '^cc:')
      )
      and (le.debit_cents - le.credit_cents) <> 0
      and (v_org_filter is null or le.org_id = v_org_filter)
  ),
  -- Filter facts to [v_from_ts, v_to_ts) + scope filters
  scoped_ds as (
    select * from ds_facts
     where tx_at >= v_from_ts and tx_at < v_to_ts
       and (v_dept_filter is null or v_dept_filter = 'DS' or (v_dept_filter = 'SHIP' and ship_rev_minor > 0) or (v_dept_filter = '3PL' and wh_rev_minor > 0))
       and (v_cc_filter is null or v_cc_filter in ('dropshipping', 'warehousing', 'shipping'))
  ),
  scoped_b2b as (
    select * from b2b_facts
     where tx_at >= v_from_ts and tx_at < v_to_ts
       and (v_dept_filter is null or department = v_dept_filter)
       and (v_cc_filter is null or cost_centre = v_cc_filter)
  ),
  scoped_other_rev as (
    select * from other_rev_facts
     where tx_at >= v_from_ts and tx_at < v_to_ts
       and (v_dept_filter is null or department = v_dept_filter)
       and (v_cc_filter is null or cost_centre = v_cc_filter)
  ),
  scoped_exp as (
    select * from standalone_exp_facts
     where tx_at >= v_from_ts and tx_at < v_to_ts
       and (v_dept_filter is null or department = v_dept_filter)
       and (v_cc_filter is null or cost_centre = v_cc_filter)
  ),
  wh_check as (
    select
      coalesce((select sum(rev_minor) from scoped_other_rev where needs_wh_cost), 0)::bigint as wh_rev,
      exists (select 1 from scoped_exp where acct_code like 'exp:warehouse:%') as has_wh_exp
  )
  select
    (coalesce((select sum(rev_minor) from scoped_ds), 0)
     + coalesce((select sum(rev_minor) from scoped_b2b), 0)
     + coalesce((select sum(rev_minor) from scoped_other_rev), 0))::bigint,
    (coalesce((select sum(coalesce(goods_cogs_minor, 0)) from scoped_ds), 0)
     + coalesce((select sum(coalesce(goods_cogs_minor, 0)) from scoped_b2b), 0))::bigint,
    (coalesce((select sum(case when not goods_unknown and not goods_estimated then coalesce(goods_cogs_minor, 0) else 0 end
                      + case when not carrier_unknown and not carrier_estimated then coalesce(carrier_cost_minor, 0) else 0 end) from scoped_ds), 0)
     + coalesce((select sum(case when not goods_unknown and not goods_estimated then coalesce(goods_cogs_minor, 0) else 0 end
                        + case when not carrier_unknown and not carrier_estimated then coalesce(carrier_cost_minor, 0) else 0 end) from scoped_b2b), 0)
     + coalesce((select sum(cost_minor) from scoped_exp), 0))::bigint,
    (coalesce((select sum(case when goods_estimated then coalesce(goods_cogs_minor, 0) else 0 end
                      + case when carrier_estimated then coalesce(carrier_cost_minor, 0) else 0 end) from scoped_ds), 0)
     + coalesce((select sum(case when goods_estimated then coalesce(goods_cogs_minor, 0) else 0 end
                        + case when carrier_estimated then coalesce(carrier_cost_minor, 0) else 0 end) from scoped_b2b), 0))::bigint,
    (coalesce((select count(*) from scoped_ds where goods_unknown or carrier_unknown), 0)
     + coalesce((select count(*) from scoped_b2b where goods_unknown or carrier_unknown), 0)
     + case when (select wh_rev > 0 and not has_wh_exp from wh_check) then 1 else 0 end)::int,
    (coalesce((select count(*) from scoped_ds where goods_estimated or carrier_estimated), 0)
     + coalesce((select count(*) from scoped_b2b where goods_estimated or carrier_estimated), 0))::int,
    (coalesce((select count(*) from scoped_ds where not goods_unknown and not carrier_unknown and not goods_estimated and not carrier_estimated), 0)
     + coalesce((select count(*) from scoped_b2b where not goods_unknown and not carrier_unknown and not goods_estimated and not carrier_estimated), 0))::int,
    (coalesce((select count(*) from scoped_ds), 0)
     + coalesce((select count(*) from scoped_b2b), 0))::int,
    (not exists (select 1 from scoped_ds where goods_unknown)
     and not exists (select 1 from scoped_b2b where goods_unknown))
  into
    v_rev_minor, v_goods_cogs_minor, v_actual_var_cost_minor, v_est_var_cost_minor,
    v_unknown_cost_count, v_estimated_cost_count, v_actual_cost_count, v_order_count,
    v_goods_cost_complete;

  v_all_cost_complete := (v_unknown_cost_count = 0);
  v_has_estimated := (v_estimated_cost_count > 0);
  v_direct_var_cost_minor := v_actual_var_cost_minor + v_est_var_cost_minor;

  if v_goods_cost_complete then
    v_gross_profit_minor := v_rev_minor - v_goods_cogs_minor;
  else
    v_gross_profit_minor := null;
  end if;

  if v_all_cost_complete then
    v_contribution_minor := v_rev_minor - v_direct_var_cost_minor;
    if v_rev_minor > 0 then
      v_contribution_margin := (v_contribution_minor::numeric(24,8) / v_rev_minor::numeric(24,8));
      v_contribution_margin_bp := round(v_contribution_margin * 10000)::integer;
    end if;
    v_profit_status := case when v_has_estimated then 'estimated' else 'known' end;
    v_cost_source_status := case when v_has_estimated then 'estimated' else 'complete' end;
  else
    v_contribution_minor := null;
    v_contribution_margin := null;
    v_contribution_margin_bp := null;
    v_profit_status := 'unknown';
    v_cost_source_status := 'cost source missing';
  end if;

  -- MTD aggregates for break-even / projected month-end operating profit
  with mtd_ds as (
    select
      public.convert_amount(coalesce(so.subtotal_cents, greatest(0::bigint, coalesce(so.total_cents, 0) - coalesce(so.vat_cents, 0))), 'USD', v_cur)::bigint as rev_minor,
      case when oc.store_order_id is null or oc.goods_cost_basis in ('none', 'mixed') then null::bigint else public.convert_amount(oc.goods_cost_cents, 'USD', v_cur)::bigint end as g_cost,
      case
        when so.fulfilment_mode = 'buyer_collects' then 0::bigint
        when exists (select 1 from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false))
          then public.convert_amount(coalesce((select sum(le.debit_cents - le.credit_cents)::bigint from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false)), 0), 'USD', v_cur)::bigint
        when oc.store_order_id is not null and (oc.shipping_cost_cents > 0 or oc.shipping_rate_card_id is not null) then public.convert_amount(oc.shipping_cost_cents, 'USD', v_cur)::bigint
        else null::bigint
      end as s_cost
    from public.store_orders so
    left join public.ds_order_costs oc on oc.store_order_id = so.id
    where (v_include_test or not coalesce(so.is_test, false))
      and so.cancelled_at is null and so.payment_state in ('paid', 'held')
      and so.created_at >= v_month_start_ts and so.created_at < least(v_month_end_ts, (v_as_of_date + 1)::timestamptz)
      and (v_org_filter is null or so.org_id = v_org_filter)
      and (v_dept_filter is null or v_dept_filter = 'DS')
  ),
  mtd_b2b as (
    select
      public.convert_amount(coalesce(o.subtotal_cents, greatest(0::bigint, o.total_cents - coalesce(o.vat_cents, 0))), trim(o.currency), v_cur)::bigint as rev_minor,
      coalesce(public.convert_amount(o.supplier_cost_minor, trim(o.currency), v_cur)::bigint,
               public.convert_amount(q.supplier_cost_minor::bigint * o.quantity::bigint, trim(q.currency), v_cur)::bigint) as g_cost,
      case
        when upper(coalesce(o.incoterm, '')) = 'EXW' or coalesce(o.shipping_cents, 0) = 0 then
          coalesce((select sum(public.convert_amount(s.rate_cents, trim(s.currency), v_cur))::bigint from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false))), 0::bigint)
        else (select sum(public.convert_amount(s.rate_cents, trim(s.currency), v_cur))::bigint from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false)))
      end as s_cost
    from public.orders o
    left join public.quotes q on q.id = o.quote_id
    where (v_include_test or not coalesce(o.is_seed, false))
      and o.status <> 'cancelled' and o.total_cents > 0
      and (o.paid_cents > 0 or o.status in ('confirmed', 'in_production', 'qc', 'balance_pending', 'balance_paid', 'ready_to_ship', 'shipped', 'delivered', 'closed'))
      and o.created_at >= v_month_start_ts and o.created_at < least(v_month_end_ts, (v_as_of_date + 1)::timestamptz)
      and (v_org_filter is null or o.org_id = v_org_filter)
      and (v_dept_filter is null or coalesce((select upper(d.code) from public.divisions d where d.id = o.division_id), 'SRC') = v_dept_filter)
  ),
  mtd_other as (
    select
      public.convert_amount((le.credit_cents - le.debit_cents)::bigint, trim(la.currency), v_cur)::bigint as rev_minor
    from public.ledger_entries le
    join public.ledger_accounts la on la.id = le.account_id and la.kind = 'revenue'
    join public.journals j on j.id = le.journal_id
    where (v_include_test or not coalesce(j.is_seed, false))
      and coalesce(j.idempotency_key, '') !~ '^(pi|poolpi|doc-ar|doc-void|poolcancel-ar|poolcancel-refund|pooldefault|escrow-pi-rev|cc):'
      and coalesce(j.ref_type, '') not in ('store_order', 'order', 'wallet_hold')
      and j.created_at >= v_month_start_ts and j.created_at < least(v_month_end_ts, (v_as_of_date + 1)::timestamptz)
      and (v_org_filter is null or le.org_id = v_org_filter)
      and (v_cc_filter is null or le.cost_centre = v_cc_filter)
      and (v_dept_filter is null or (
        case
          when j.report_line = 'advertising' or la.code like 'rev:ads%' then 'ADS'
          when la.code like 'rev:saas%' then 'SAAS'
          when la.code like 'rev:warehouse%' then '3PL'
          when j.division_id is not null then public._leakage_dept_from_division(j.division_id, 'PLATFORM')
          else 'PLATFORM'
        end
      ) = v_dept_filter)
  ),
  mtd_exp as (
    select
      public.convert_amount((le.debit_cents - le.credit_cents)::bigint, trim(la.currency), v_cur)::bigint as cost_minor
    from public.ledger_entries le
    join public.ledger_accounts la on la.id = le.account_id and la.kind = 'expense'
    join public.journals j on j.id = le.journal_id
    where (v_include_test or not coalesce(j.is_seed, false))
      and (
        la.code like 'exp:warehouse:%'
        or la.code in ('exp:processor_fees', 'exp:bank_fees', 'exp:partner_commission', 'exp:refunds')
        or (la.code = 'exp:shipping:carrier' and coalesce(j.ref_type, '') <> 'store_order' and coalesce(j.idempotency_key, '') !~ '^cc:')
      )
      and j.created_at >= v_month_start_ts and j.created_at < least(v_month_end_ts, (v_as_of_date + 1)::timestamptz)
      and (v_org_filter is null or le.org_id = v_org_filter)
      and (v_cc_filter is null or le.cost_centre = v_cc_filter)
      and (v_dept_filter is null or (
        case
          when la.code like 'exp:warehouse%' then '3PL'
          when la.code like 'exp:shipping%' then 'SHIP'
          when la.code like 'exp:partner_commission%' then 'DS'
          when j.division_id is not null then public._leakage_dept_from_division(j.division_id, 'PLATFORM')
          else 'PLATFORM'
        end
      ) = v_dept_filter)
  )
  select
    (coalesce((select sum(rev_minor) from mtd_ds), 0)
     + coalesce((select sum(rev_minor) from mtd_b2b), 0)
     + coalesce((select sum(rev_minor) from mtd_other), 0))::bigint,
    (coalesce((select sum(coalesce(g_cost, 0) + coalesce(s_cost, 0)) from mtd_ds), 0)
     + coalesce((select sum(coalesce(g_cost, 0) + coalesce(s_cost, 0)) from mtd_b2b), 0)
     + coalesce((select sum(cost_minor) from mtd_exp), 0))::bigint,
    (coalesce((select count(*) from mtd_ds), 0) + coalesce((select count(*) from mtd_b2b), 0))::int,
    (coalesce((select count(*) from mtd_ds where g_cost is null or s_cost is null), 0)
     + coalesce((select count(*) from mtd_b2b where g_cost is null or s_cost is null), 0))::int
  into v_mtd_rev_minor, v_mtd_var_cost_minor, v_mtd_order_count, v_mtd_unknown_count;

  if v_mtd_unknown_count = 0 and v_all_cost_complete then
    v_mtd_contribution_minor := v_mtd_rev_minor - v_mtd_var_cost_minor;
  else
    v_mtd_contribution_minor := null;
  end if;

  -- Operating expenses evaluation (all NULL / 0 active rows => 'unknown')
  select count(*)::int,
         count(*) filter (where oe.amount_minor is null)::int,
         coalesce(sum(
           case
             when oe.amount_minor is null then 0::bigint
             when oe.period = 'daily' then public.pricing_round_half_up(public.convert_amount(oe.amount_minor, trim(oe.currency), v_cur)::numeric * v_days_in_month::numeric, v_cur)
             else public.convert_amount(oe.amount_minor, trim(oe.currency), v_cur)::bigint
           end
         ), 0)::bigint
    into v_opex_row_count, v_opex_null_count, v_fixed_opex_minor
    from public.operating_expenses oe
   where oe.status = 'active'
     and (oe.effective_from is null or oe.effective_from < v_month_end_ts)
     and (oe.effective_to is null or oe.effective_to > v_month_start_ts)
     and (oe.period_month is null or oe.period_month = v_month_start)
     and (v_dept_filter is null or oe.department_scope is null or oe.department_scope in ('ALL', v_dept_filter))
     and (v_cc_filter is null or oe.cost_centre is null or oe.cost_centre in ('shared', v_cc_filter));

  if v_opex_row_count = 0 or v_opex_null_count > 0 then
    v_fixed_opex_minor := null;
    v_opex_status := 'unknown';
  else
    v_opex_status := 'known';
  end if;

  -- Break-even & projection formulas (strictly unknown if any cost/opex input is unknown)
  if v_opex_status = 'known' and v_contribution_minor is not null and v_contribution_margin is not null then
    if v_contribution_margin > 0 then
      v_break_even_sales_minor := public.pricing_round_half_up(v_fixed_opex_minor::numeric(24,8) / v_contribution_margin, v_cur);
      v_break_even_status := 'known';
    else
      v_break_even_sales_minor := null;
      v_break_even_status := 'unreachable';
    end if;

    if v_mtd_contribution_minor is not null then
      v_remaining_break_even_minor := greatest(0::bigint, v_fixed_opex_minor - v_mtd_contribution_minor);

      if v_remaining_break_even_minor = 0 then
        v_required_daily_order_volume := 0;
        v_required_daily_volume_status := 'achieved';
      elsif v_mtd_order_count > 0 and v_remaining_days > 0 then
        v_avg_contrib_per_order := v_mtd_contribution_minor::numeric(24,8) / v_mtd_order_count::numeric(24,8);
        if v_avg_contrib_per_order > 0 then
          v_required_daily_order_volume := ceil((v_remaining_break_even_minor::numeric(24,8) / v_avg_contrib_per_order) / v_remaining_days::numeric(24,8))::bigint;
          v_required_daily_volume_status := 'known';
        else
          v_required_daily_order_volume := null;
          v_required_daily_volume_status := 'unreachable';
        end if;
      else
        v_required_daily_order_volume := null;
        v_required_daily_volume_status := case when v_remaining_days = 0 then 'no_remaining_days' else 'insufficient_order_history' end;
      end if;

      v_projected_month_end_op_profit_minor := public.pricing_round_half_up(
        ((v_mtd_contribution_minor::numeric(24,8) / v_elapsed_days::numeric(24,8)) * v_days_in_month::numeric(24,8)) - v_fixed_opex_minor::numeric(24,8),
        v_cur
      );
      v_projected_op_profit_status := 'known';
    end if;
  end if;

  -- Daily contribution breakdown
  with tx_base as (
    select
      (so.created_at at time zone 'UTC')::date as d,
      date_trunc('month', so.created_at at time zone 'UTC')::date as m,
      public.convert_amount(coalesce(so.subtotal_cents, greatest(0::bigint, coalesce(so.total_cents, 0) - coalesce(so.vat_cents, 0))), 'USD', v_cur)::bigint as rev_minor,
      case when oc.store_order_id is null or oc.goods_cost_basis in ('none', 'mixed') then null::bigint else public.convert_amount(oc.goods_cost_cents, 'USD', v_cur)::bigint end as g_cost,
      case when oc.store_order_id is not null and oc.goods_cost_basis = 'supplier_cost' then true else false end as g_est,
      case
        when so.fulfilment_mode = 'buyer_collects' then 0::bigint
        when exists (select 1 from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false))
          then public.convert_amount(coalesce((select sum(le.debit_cents - le.credit_cents)::bigint from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false)), 0), 'USD', v_cur)::bigint
        when oc.store_order_id is not null and (oc.shipping_cost_cents > 0 or oc.shipping_rate_card_id is not null) then public.convert_amount(oc.shipping_cost_cents, 'USD', v_cur)::bigint
        else null::bigint
      end as s_cost,
      (so.fulfilment_mode <> 'buyer_collects' and oc.store_order_id is not null and (oc.shipping_cost_cents > 0 or oc.shipping_rate_card_id is not null)
       and not exists (select 1 from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id)) as s_est
    from public.store_orders so
    left join public.ds_order_costs oc on oc.store_order_id = so.id
    where (v_include_test or not coalesce(so.is_test, false))
      and so.cancelled_at is null and so.payment_state in ('paid', 'held')
      and so.created_at >= v_from_ts and so.created_at < v_to_ts
      and (v_org_filter is null or so.org_id = v_org_filter)
      and (v_dept_filter is null or v_dept_filter = 'DS')
    union all
    select
      (o.created_at at time zone 'UTC')::date,
      date_trunc('month', o.created_at at time zone 'UTC')::date,
      public.convert_amount(coalesce(o.subtotal_cents, greatest(0::bigint, o.total_cents - coalesce(o.vat_cents, 0))), trim(o.currency), v_cur)::bigint,
      coalesce(public.convert_amount(o.supplier_cost_minor, trim(o.currency), v_cur)::bigint,
               public.convert_amount(q.supplier_cost_minor::bigint * o.quantity::bigint, trim(q.currency), v_cur)::bigint),
      (o.supplier_cost_minor is null and q.supplier_cost_minor is not null),
      case
        when upper(coalesce(o.incoterm, '')) = 'EXW' or coalesce(o.shipping_cents, 0) = 0 then
          coalesce((select sum(public.convert_amount(s.rate_cents, trim(s.currency), v_cur))::bigint from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false))), 0::bigint)
        else (select sum(public.convert_amount(s.rate_cents, trim(s.currency), v_cur))::bigint from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false)))
      end,
      false
    from public.orders o
    left join public.quotes q on q.id = o.quote_id
    where (v_include_test or not coalesce(o.is_seed, false))
      and o.status <> 'cancelled' and o.total_cents > 0
      and (o.paid_cents > 0 or o.status in ('confirmed', 'in_production', 'qc', 'balance_pending', 'balance_paid', 'ready_to_ship', 'shipped', 'delivered', 'closed'))
      and o.created_at >= v_from_ts and o.created_at < v_to_ts
      and (v_org_filter is null or o.org_id = v_org_filter)
      and (v_dept_filter is null or coalesce((select upper(d.code) from public.divisions d where d.id = o.division_id), 'SRC') = v_dept_filter)
    union all
    select
      (j.created_at at time zone 'UTC')::date,
      date_trunc('month', j.created_at at time zone 'UTC')::date,
      public.convert_amount((le.credit_cents - le.debit_cents)::bigint, trim(la.currency), v_cur)::bigint,
      0::bigint, false, 0::bigint, false
    from public.ledger_entries le
    join public.ledger_accounts la on la.id = le.account_id and la.kind = 'revenue'
    join public.journals j on j.id = le.journal_id
    where (v_include_test or not coalesce(j.is_seed, false))
      and coalesce(j.idempotency_key, '') !~ '^(pi|poolpi|doc-ar|doc-void|poolcancel-ar|poolcancel-refund|pooldefault|escrow-pi-rev|cc):'
      and coalesce(j.ref_type, '') not in ('store_order', 'order', 'wallet_hold')
      and j.created_at >= v_from_ts and j.created_at < v_to_ts
      and (v_org_filter is null or le.org_id = v_org_filter)
      and (v_cc_filter is null or le.cost_centre = v_cc_filter)
      and (v_dept_filter is null or (
        case
          when j.report_line = 'advertising' or la.code like 'rev:ads%' then 'ADS'
          when la.code like 'rev:saas%' then 'SAAS'
          when la.code like 'rev:warehouse%' then '3PL'
          when j.division_id is not null then public._leakage_dept_from_division(j.division_id, 'PLATFORM')
          else 'PLATFORM'
        end
      ) = v_dept_filter)
    union all
    select
      (j.created_at at time zone 'UTC')::date,
      date_trunc('month', j.created_at at time zone 'UTC')::date,
      0::bigint,
      0::bigint, false,
      public.convert_amount((le.debit_cents - le.credit_cents)::bigint, trim(la.currency), v_cur)::bigint,
      false
    from public.ledger_entries le
    join public.ledger_accounts la on la.id = le.account_id and la.kind = 'expense'
    join public.journals j on j.id = le.journal_id
    where (v_include_test or not coalesce(j.is_seed, false))
      and (
        la.code like 'exp:warehouse:%'
        or la.code in ('exp:processor_fees', 'exp:bank_fees', 'exp:partner_commission', 'exp:refunds')
        or (la.code = 'exp:shipping:carrier' and coalesce(j.ref_type, '') <> 'store_order' and coalesce(j.idempotency_key, '') !~ '^cc:')
      )
      and j.created_at >= v_from_ts and j.created_at < v_to_ts
      and (v_org_filter is null or le.org_id = v_org_filter)
      and (v_cc_filter is null or le.cost_centre = v_cc_filter)
      and (v_dept_filter is null or (
        case
          when la.code like 'exp:warehouse%' then '3PL'
          when la.code like 'exp:shipping%' then 'SHIP'
          when la.code like 'exp:partner_commission%' then 'DS'
          when j.division_id is not null then public._leakage_dept_from_division(j.division_id, 'PLATFORM')
          else 'PLATFORM'
        end
      ) = v_dept_filter)
  )
  select
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'date', x.d,
        'revenue_minor', x.rev,
        'actual_variable_cost_minor', x.act_cost,
        'estimated_variable_cost_minor', x.est_cost,
        'direct_variable_costs_minor', case when x.unk = 0 then x.act_cost + x.est_cost else null end,
        'contribution_minor', case when x.unk = 0 then x.rev - (x.act_cost + x.est_cost) else null end,
        'profit_status', case when x.unk > 0 then 'unknown' when x.est_cnt > 0 then 'estimated' else 'known' end,
        'cost_source_status', case when x.unk > 0 then 'cost source missing' when x.est_cnt > 0 then 'estimated' else 'complete' end
      ) order by x.d)
      from (
        select d, sum(rev_minor)::bigint as rev,
               sum(case when g_cost is not null and not g_est then g_cost else 0 end + case when s_cost is not null and not s_est then s_cost else 0 end)::bigint as act_cost,
               sum(case when g_cost is not null and g_est then g_cost else 0 end + case when s_cost is not null and s_est then s_cost else 0 end)::bigint as est_cost,
               count(*) filter (where g_cost is null or s_cost is null)::int as unk,
               count(*) filter (where g_est or s_est)::int as est_cnt
          from tx_base
         group by d
      ) x
    ), '[]'::jsonb),
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'month', to_char(x.m, 'YYYY-MM'),
        'revenue_minor', x.rev,
        'actual_variable_cost_minor', x.act_cost,
        'estimated_variable_cost_minor', x.est_cost,
        'direct_variable_costs_minor', case when x.unk = 0 then x.act_cost + x.est_cost else null end,
        'contribution_minor', case when x.unk = 0 then x.rev - (x.act_cost + x.est_cost) else null end,
        'fixed_opex_minor', v_fixed_opex_minor,
        'operating_profit_minor', case when x.unk = 0 and v_fixed_opex_minor is not null then (x.rev - (x.act_cost + x.est_cost)) - v_fixed_opex_minor else null end,
        'profit_status', case when x.unk > 0 or v_fixed_opex_minor is null then 'unknown' when x.est_cnt > 0 then 'estimated' else 'known' end,
        'cost_source_status', case when x.unk > 0 then 'cost source missing' when x.est_cnt > 0 then 'estimated' else 'complete' end
      ) order by x.m)
      from (
        select m, sum(rev_minor)::bigint as rev,
               sum(case when g_cost is not null and not g_est then g_cost else 0 end + case when s_cost is not null and not s_est then s_cost else 0 end)::bigint as act_cost,
               sum(case when g_cost is not null and g_est then g_cost else 0 end + case when s_cost is not null and s_est then s_cost else 0 end)::bigint as est_cost,
               count(*) filter (where g_cost is null or s_cost is null)::int as unk,
               count(*) filter (where g_est or s_est)::int as est_cnt
          from tx_base
         group by m
      ) x
    ), '[]'::jsonb)
  into v_daily, v_monthly;

  -- Department breakdown
  with dept_rows as (
    select
      'DS'::text as dept,
      public.convert_amount(coalesce(so.subtotal_cents, greatest(0::bigint, coalesce(so.total_cents, 0) - coalesce(so.vat_cents, 0))), 'USD', v_cur)::bigint as rev_minor,
      case when oc.store_order_id is null or oc.goods_cost_basis in ('none', 'mixed') then null::bigint else public.convert_amount(oc.goods_cost_cents, 'USD', v_cur)::bigint end as g_cost,
      (oc.store_order_id is not null and oc.goods_cost_basis = 'supplier_cost') as g_est,
      case
        when so.fulfilment_mode = 'buyer_collects' then 0::bigint
        when exists (select 1 from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false))
          then public.convert_amount(coalesce((select sum(le.debit_cents - le.credit_cents)::bigint from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false)), 0), 'USD', v_cur)::bigint
        when oc.store_order_id is not null and (oc.shipping_cost_cents > 0 or oc.shipping_rate_card_id is not null) then public.convert_amount(oc.shipping_cost_cents, 'USD', v_cur)::bigint
        else null::bigint
      end as s_cost,
      false as s_est
    from public.store_orders so
    left join public.ds_order_costs oc on oc.store_order_id = so.id
    where (v_include_test or not coalesce(so.is_test, false))
      and so.cancelled_at is null and so.payment_state in ('paid', 'held')
      and so.created_at >= v_from_ts and so.created_at < v_to_ts
      and (v_org_filter is null or so.org_id = v_org_filter)
    union all
    select
      coalesce((select upper(d.code) from public.divisions d where d.id = o.division_id), 'SRC'),
      public.convert_amount(coalesce(o.subtotal_cents, greatest(0::bigint, o.total_cents - coalesce(o.vat_cents, 0))), trim(o.currency), v_cur)::bigint,
      coalesce(public.convert_amount(o.supplier_cost_minor, trim(o.currency), v_cur)::bigint,
               public.convert_amount(q.supplier_cost_minor::bigint * o.quantity::bigint, trim(q.currency), v_cur)::bigint),
      (o.supplier_cost_minor is null and q.supplier_cost_minor is not null),
      case
        when upper(coalesce(o.incoterm, '')) = 'EXW' or coalesce(o.shipping_cents, 0) = 0 then
          coalesce((select sum(public.convert_amount(s.rate_cents, trim(s.currency), v_cur))::bigint from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false))), 0::bigint)
        else (select sum(public.convert_amount(s.rate_cents, trim(s.currency), v_cur))::bigint from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false)))
      end,
      false
    from public.orders o
    left join public.quotes q on q.id = o.quote_id
    where (v_include_test or not coalesce(o.is_seed, false))
      and o.status <> 'cancelled' and o.total_cents > 0
      and (o.paid_cents > 0 or o.status in ('confirmed', 'in_production', 'qc', 'balance_pending', 'balance_paid', 'ready_to_ship', 'shipped', 'delivered', 'closed'))
      and o.created_at >= v_from_ts and o.created_at < v_to_ts
      and (v_org_filter is null or o.org_id = v_org_filter)
    union all
    select
      case
        when j.report_line = 'advertising' or la.code like 'rev:ads%' then 'ADS'
        when la.code like 'rev:saas%' then 'SAAS'
        when la.code like 'rev:warehouse%' then '3PL'
        when j.division_id is not null then public._leakage_dept_from_division(j.division_id, 'PLATFORM')
        else 'PLATFORM'
      end,
      public.convert_amount((le.credit_cents - le.debit_cents)::bigint, trim(la.currency), v_cur)::bigint,
      0::bigint, false,
      case when la.code like 'rev:warehouse%' and not exists (
        select 1 from public.ledger_entries le2 join public.ledger_accounts la2 on la2.id = le2.account_id and la2.code like 'exp:warehouse:%'
        join public.journals j2 on j2.id = le2.journal_id where (v_include_test or not coalesce(j2.is_seed, false)) and j2.created_at >= v_from_ts and j2.created_at < v_to_ts
      ) then null::bigint else 0::bigint end,
      false
    from public.ledger_entries le
    join public.ledger_accounts la on la.id = le.account_id and la.kind = 'revenue'
    join public.journals j on j.id = le.journal_id
    where (v_include_test or not coalesce(j.is_seed, false))
      and coalesce(j.idempotency_key, '') !~ '^(pi|poolpi|doc-ar|doc-void|poolcancel-ar|poolcancel-refund|pooldefault|escrow-pi-rev|cc):'
      and coalesce(j.ref_type, '') not in ('store_order', 'order', 'wallet_hold')
      and j.created_at >= v_from_ts and j.created_at < v_to_ts
      and (v_org_filter is null or le.org_id = v_org_filter)
    union all
    select
      case
        when la.code like 'exp:warehouse%' then '3PL'
        when la.code like 'exp:shipping%' then 'SHIP'
        when la.code like 'exp:partner_commission%' then 'DS'
        when j.division_id is not null then public._leakage_dept_from_division(j.division_id, 'PLATFORM')
        else 'PLATFORM'
      end,
      0::bigint, 0::bigint, false,
      public.convert_amount((le.debit_cents - le.credit_cents)::bigint, trim(la.currency), v_cur)::bigint,
      false
    from public.ledger_entries le
    join public.ledger_accounts la on la.id = le.account_id and la.kind = 'expense'
    join public.journals j on j.id = le.journal_id
    where (v_include_test or not coalesce(j.is_seed, false))
      and (
        la.code like 'exp:warehouse:%'
        or la.code in ('exp:processor_fees', 'exp:bank_fees', 'exp:partner_commission', 'exp:refunds')
        or (la.code = 'exp:shipping:carrier' and coalesce(j.ref_type, '') <> 'store_order' and coalesce(j.idempotency_key, '') !~ '^cc:')
      )
      and j.created_at >= v_from_ts and j.created_at < v_to_ts
      and (v_org_filter is null or le.org_id = v_org_filter)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'department', d.dept,
    'revenue_minor', d.rev,
    'goods_cogs_minor', case when d.g_unk = 0 then d.g_tot else null end,
    'actual_variable_cost_minor', d.act_cost,
    'estimated_variable_cost_minor', d.est_cost,
    'direct_variable_costs_minor', case when d.unk = 0 then d.act_cost + d.est_cost else null end,
    'gross_profit_minor', case when d.g_unk = 0 then d.rev - d.g_tot else null end,
    'contribution_minor', case when d.unk = 0 then d.rev - (d.act_cost + d.est_cost) else null end,
    'contribution_margin', case when d.unk = 0 and d.rev > 0 then round(((d.rev - (d.act_cost + d.est_cost))::numeric(24,8) / d.rev::numeric(24,8)), 6) else null end,
    'profit_status', case when d.unk > 0 then 'unknown' when d.est_cnt > 0 then 'estimated' else 'known' end,
    'cost_source_status', case when d.unk > 0 then 'cost source missing' when d.est_cnt > 0 then 'estimated' else 'complete' end
  ) order by d.dept), '[]'::jsonb)
  into v_by_department
  from (
    select dept,
           sum(rev_minor)::bigint as rev,
           sum(coalesce(g_cost, 0))::bigint as g_tot,
           count(*) filter (where g_cost is null)::int as g_unk,
           sum(case when g_cost is not null and not g_est then g_cost else 0 end + case when s_cost is not null and not s_est then s_cost else 0 end)::bigint as act_cost,
           sum(case when g_cost is not null and g_est then g_cost else 0 end + case when s_cost is not null and s_est then s_cost else 0 end)::bigint as est_cost,
           count(*) filter (where g_cost is null or s_cost is null)::int as unk,
           count(*) filter (where g_est or s_est)::int as est_cnt
      from dept_rows
     where v_dept_filter is null or dept = v_dept_filter
     group by dept
  ) d;

  -- Cost-centre breakdown (extending M305 cc_report with per-centre unknown/estimated status)
  v_by_cost_centre := coalesce((
    select jsonb_agg(
      (elem - 'margin_cents' - 'margin_pct') || jsonb_build_object(
        'direct_variable_costs_minor', case
          when (elem ->> 'centre') = 'dropshipping' and coalesce((v_cc_base ->> 'goods_cost_gaps')::int, 0) > 0 then null
          when (elem ->> 'centre') = 'warehousing' and (elem ->> 'revenue_cents')::bigint > 0 and (elem ->> 'cost_cents')::bigint = 0 then null
          else public.convert_amount((elem ->> 'cost_cents')::bigint, 'USD', v_cur)
        end,
        'contribution_minor', case
          when (elem ->> 'centre') = 'dropshipping' and coalesce((v_cc_base ->> 'goods_cost_gaps')::int, 0) > 0 then null
          when (elem ->> 'centre') = 'warehousing' and (elem ->> 'revenue_cents')::bigint > 0 and (elem ->> 'cost_cents')::bigint = 0 then null
          else public.convert_amount((elem ->> 'margin_cents')::bigint, 'USD', v_cur)
        end,
        'profit_status', case
          when (elem ->> 'centre') = 'dropshipping' and coalesce((v_cc_base ->> 'goods_cost_gaps')::int, 0) > 0 then 'unknown'
          when (elem ->> 'centre') = 'warehousing' and (elem ->> 'revenue_cents')::bigint > 0 and (elem ->> 'cost_cents')::bigint = 0 then 'unknown'
          when (elem ->> 'centre') = 'dropshipping' and coalesce((v_cc_base ->> 'goods_cost_estimated')::int, 0) > 0 then 'estimated'
          else 'known'
        end,
        'cost_source_status', case
          when (elem ->> 'centre') = 'dropshipping' and coalesce((v_cc_base ->> 'goods_cost_gaps')::int, 0) > 0 then 'cost source missing'
          when (elem ->> 'centre') = 'warehousing' and (elem ->> 'revenue_cents')::bigint > 0 and (elem ->> 'cost_cents')::bigint = 0 then 'cost source missing'
          when (elem ->> 'centre') = 'dropshipping' and coalesce((v_cc_base ->> 'goods_cost_estimated')::int, 0) > 0 then 'estimated'
          else 'complete'
        end
      )
    )
    from jsonb_array_elements(coalesce(v_cc_base -> 'centres', '[]'::jsonb)) elem
    where v_cc_filter is null or (elem ->> 'centre') = v_cc_filter
  ), '[]'::jsonb);

  -- Customer profitability
  with cust_rows as (
    select
      so.org_id,
      public.convert_amount(coalesce(so.subtotal_cents, greatest(0::bigint, coalesce(so.total_cents, 0) - coalesce(so.vat_cents, 0))), 'USD', v_cur)::bigint as rev_minor,
      case when oc.store_order_id is null or oc.goods_cost_basis in ('none', 'mixed') then null::bigint else public.convert_amount(oc.goods_cost_cents, 'USD', v_cur)::bigint end as g_cost,
      (oc.store_order_id is not null and oc.goods_cost_basis = 'supplier_cost') as g_est,
      case
        when so.fulfilment_mode = 'buyer_collects' then 0::bigint
        when exists (select 1 from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false))
          then public.convert_amount(coalesce((select sum(le.debit_cents - le.credit_cents)::bigint from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id and not coalesce(j.is_seed, false)), 0), 'USD', v_cur)::bigint
        when oc.store_order_id is not null and (oc.shipping_cost_cents > 0 or oc.shipping_rate_card_id is not null) then public.convert_amount(oc.shipping_cost_cents, 'USD', v_cur)::bigint
        else null::bigint
      end as s_cost
    from public.store_orders so
    left join public.ds_order_costs oc on oc.store_order_id = so.id
    where (v_include_test or not coalesce(so.is_test, false))
      and so.cancelled_at is null and so.payment_state in ('paid', 'held')
      and so.created_at >= v_from_ts and so.created_at < v_to_ts
      and (v_org_filter is null or so.org_id = v_org_filter)
    union all
    select
      o.org_id,
      public.convert_amount(coalesce(o.subtotal_cents, greatest(0::bigint, o.total_cents - coalesce(o.vat_cents, 0))), trim(o.currency), v_cur)::bigint,
      coalesce(public.convert_amount(o.supplier_cost_minor, trim(o.currency), v_cur)::bigint,
               public.convert_amount(q.supplier_cost_minor::bigint * o.quantity::bigint, trim(q.currency), v_cur)::bigint),
      (o.supplier_cost_minor is null and q.supplier_cost_minor is not null),
      case
        when upper(coalesce(o.incoterm, '')) = 'EXW' or coalesce(o.shipping_cents, 0) = 0 then
          coalesce((select sum(public.convert_amount(s.rate_cents, trim(s.currency), v_cur))::bigint from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false))), 0::bigint)
        else (select sum(public.convert_amount(s.rate_cents, trim(s.currency), v_cur))::bigint from public.shipments s where s.order_id = o.id and s.rate_cents is not null and (v_include_test or not coalesce(s.is_seed, false)))
      end
    from public.orders o
    left join public.quotes q on q.id = o.quote_id
    where (v_include_test or not coalesce(o.is_seed, false))
      and o.status <> 'cancelled' and o.total_cents > 0
      and (o.paid_cents > 0 or o.status in ('confirmed', 'in_production', 'qc', 'balance_pending', 'balance_paid', 'ready_to_ship', 'shipped', 'delivered', 'closed'))
      and o.created_at >= v_from_ts and o.created_at < v_to_ts
      and (v_org_filter is null or o.org_id = v_org_filter)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'org_id', c.org_id,
    'org_name', org.name,
    'buyer_code', org.buyer_code,
    'order_count', c.ord_cnt,
    'revenue_minor', c.rev,
    'actual_variable_cost_minor', c.act_cost,
    'estimated_variable_cost_minor', c.est_cost,
    'direct_variable_costs_minor', case when c.unk = 0 then c.act_cost + c.est_cost else null end,
    'contribution_minor', case when c.unk = 0 then c.rev - (c.act_cost + c.est_cost) else null end,
    'contribution_margin', case when c.unk = 0 and c.rev > 0 then round(((c.rev - (c.act_cost + c.est_cost))::numeric(24,8) / c.rev::numeric(24,8)), 6) else null end,
    'profit_status', case when c.unk > 0 then 'unknown' when c.est_cnt > 0 then 'estimated' else 'known' end,
    'cost_source_status', case when c.unk > 0 then 'cost source missing' when c.est_cnt > 0 then 'estimated' else 'complete' end
  ) order by c.rev desc), '[]'::jsonb)
  into v_by_customer
  from (
    select org_id, count(*)::int as ord_cnt, sum(rev_minor)::bigint as rev,
           sum(case when g_cost is not null and not g_est then g_cost else 0 end + coalesce(s_cost, 0))::bigint as act_cost,
           sum(case when g_cost is not null and g_est then g_cost else 0 end)::bigint as est_cost,
           count(*) filter (where g_cost is null or s_cost is null)::int as unk,
           count(*) filter (where g_est)::int as est_cnt
      from cust_rows
     group by org_id
  ) c
  join public.organizations org on org.id = c.org_id;

  -- Product profitability (Dropship items + B2B product orders)
  with prod_rows as (
    select
      'dropship_product'::text as product_kind,
      soi.product_id,
      max(dp.title) as product_title,
      sum(soi.qty)::bigint as units_sold,
      sum(public.convert_amount(soi.line_product_cents, 'USD', v_cur))::bigint as rev_minor,
      sum(
        case
          when oc.store_order_id is null or oc.goods_cost_basis in ('none', 'mixed') then null::bigint
          when dv.pool_kind = 'private' then 0::bigint
          when coalesce(so.product_cents, 0) > 0 then
            public.pricing_round_half_up(public.convert_amount(oc.goods_cost_cents, 'USD', v_cur)::numeric * soi.line_product_cents::numeric / so.product_cents::numeric, v_cur)
          else 0::bigint
        end
      )::bigint as goods_cost_minor,
      count(*) filter (where oc.store_order_id is null or oc.goods_cost_basis in ('none', 'mixed'))::int as unk,
      count(*) filter (where oc.goods_cost_basis = 'supplier_cost')::int as est_cnt
    from public.store_order_items soi
    join public.store_orders so on so.id = soi.store_order_id
    join public.dropship_variants dv on dv.id = soi.variant_id
    join public.dropship_products dp on dp.id = soi.product_id
    left join public.ds_order_costs oc on oc.store_order_id = so.id
    where (v_include_test or not coalesce(so.is_test, false))
      and so.cancelled_at is null and so.payment_state in ('paid', 'held')
      and so.created_at >= v_from_ts and so.created_at < v_to_ts
      and (v_org_filter is null or so.org_id = v_org_filter)
    group by soi.product_id
    union all
    select
      'catalog_product'::text,
      r.product_id,
      max(p.title),
      sum(o.quantity)::bigint,
      sum(public.convert_amount(o.unit_price_cents::bigint * o.quantity::bigint, trim(o.currency), v_cur))::bigint,
      sum(coalesce(public.convert_amount(o.supplier_cost_minor, trim(o.currency), v_cur)::bigint,
                   public.convert_amount(q.supplier_cost_minor::bigint * o.quantity::bigint, trim(q.currency), v_cur)::bigint))::bigint,
      count(*) filter (where o.supplier_cost_minor is null and q.supplier_cost_minor is null)::int,
      count(*) filter (where o.supplier_cost_minor is null and q.supplier_cost_minor is not null)::int
    from public.orders o
    join public.rfqs r on r.id = o.rfq_id
    join public.products p on p.id = r.product_id
    left join public.quotes q on q.id = o.quote_id
    where (v_include_test or not coalesce(o.is_seed, false))
      and o.status <> 'cancelled' and o.total_cents > 0
      and (o.paid_cents > 0 or o.status in ('confirmed', 'in_production', 'qc', 'balance_pending', 'balance_paid', 'ready_to_ship', 'shipped', 'delivered', 'closed'))
      and o.created_at >= v_from_ts and o.created_at < v_to_ts
      and (v_org_filter is null or o.org_id = v_org_filter)
    group by r.product_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'product_kind', pr.product_kind,
    'product_id', pr.product_id,
    'product_title', pr.product_title,
    'units_sold', pr.units_sold,
    'revenue_minor', pr.rev_minor,
    'goods_cogs_minor', case when pr.unk = 0 then pr.goods_cost_minor else null end,
    'gross_profit_minor', case when pr.unk = 0 then pr.rev_minor - pr.goods_cost_minor else null end,
    'profit_status', case when pr.unk > 0 then 'unknown' when pr.est_cnt > 0 then 'estimated' else 'known' end,
    'cost_source_status', case when pr.unk > 0 then 'cost source missing' when pr.est_cnt > 0 then 'estimated' else 'complete' end
  ) order by pr.rev_minor desc), '[]'::jsonb)
  into v_by_product
  from prod_rows pr;

  -- Shipping lane profitability (origin + destination + service)
  with lane_rows as (
    select
      coalesce(
        (select max(dp.origin_country)::text from public.store_order_items soi join public.dropship_products dp on dp.id = soi.product_id where soi.store_order_id = so.id),
        'CN'
      ) as origin_country,
      so.destination_country::text as destination_country,
      coalesce(so.shipping_method, 'unknown') || ':' || coalesce(rc.carrier_code, case when so.fulfilment_mode = 'buyer_collects' then 'buyer_collects' else 'unassigned' end) as service_key,
      public.convert_amount(coalesce(so.shipping_cents, 0), 'USD', v_cur)::bigint as ship_rev_minor,
      case
        when so.fulfilment_mode = 'buyer_collects' then 0::bigint
        when exists (select 1 from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id)
          then public.convert_amount(coalesce((select sum(le.debit_cents - le.credit_cents)::bigint from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id), 0), 'USD', v_cur)::bigint
        when oc.store_order_id is not null and (oc.shipping_cost_cents > 0 or oc.shipping_rate_card_id is not null)
          then public.convert_amount(oc.shipping_cost_cents, 'USD', v_cur)::bigint
        else null::bigint
      end as carrier_cost_minor,
      (so.fulfilment_mode <> 'buyer_collects' and oc.store_order_id is not null and (oc.shipping_cost_cents > 0 or oc.shipping_rate_card_id is not null)
       and not exists (select 1 from public.ledger_entries le join public.ledger_accounts la on la.id = le.account_id and la.code = 'exp:shipping:carrier' join public.journals j on j.id = le.journal_id where j.ref_type = 'store_order' and j.ref_id = so.id)) as is_est
    from public.store_orders so
    left join public.ds_order_costs oc on oc.store_order_id = so.id
    left join public.shipping_rate_cards rc on rc.id = coalesce(oc.shipping_rate_card_id, so.shipping_rate_card_id)
    where (v_include_test or not coalesce(so.is_test, false))
      and so.cancelled_at is null and so.payment_state in ('paid', 'held')
      and so.created_at >= v_from_ts and so.created_at < v_to_ts
      and (v_org_filter is null or so.org_id = v_org_filter)
    union all
    select
      coalesce((select max(p.origin_country)::text from public.products p where p.id = r.product_id), 'CN'),
      coalesce(r.destination_country, 'ZZ'),
      coalesce(s.service_code, o.incoterm, 'standard') || ':' || coalesce(s.carrier_code, 'unassigned'),
      public.convert_amount(coalesce(o.shipping_cents, 0), trim(o.currency), v_cur)::bigint,
      case when s.rate_cents is not null then public.convert_amount(s.rate_cents, trim(s.currency), v_cur)::bigint else null::bigint end,
      false
    from public.shipments s
    join public.orders o on o.id = s.order_id
    left join public.rfqs r on r.id = o.rfq_id
    where (v_include_test or not coalesce(s.is_seed, false))
      and o.status <> 'cancelled'
      and s.created_at >= v_from_ts and s.created_at < v_to_ts
      and (v_org_filter is null or o.org_id = v_org_filter)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'origin', l.origin_country,
    'destination', l.destination_country,
    'service', l.service_key,
    'shipment_count', l.cnt,
    'shipping_revenue_minor', l.rev,
    'actual_carrier_cost_minor', l.act_cost,
    'estimated_carrier_cost_minor', l.est_cost,
    'carrier_cost_minor', case when l.unk = 0 then l.act_cost + l.est_cost else null end,
    'lane_contribution_minor', case when l.unk = 0 then l.rev - (l.act_cost + l.est_cost) else null end,
    'profit_status', case when l.unk > 0 then 'unknown' when l.est_cnt > 0 then 'estimated' else 'known' end,
    'cost_source_status', case when l.unk > 0 then 'cost source missing' when l.est_cnt > 0 then 'estimated' else 'complete' end
  ) order by l.rev desc), '[]'::jsonb)
  into v_by_lane
  from (
    select origin_country, destination_country, service_key,
           count(*)::int as cnt,
           sum(ship_rev_minor)::bigint as rev,
           sum(case when carrier_cost_minor is not null and not is_est then carrier_cost_minor else 0 end)::bigint as act_cost,
           sum(case when carrier_cost_minor is not null and is_est then carrier_cost_minor else 0 end)::bigint as est_cost,
           count(*) filter (where carrier_cost_minor is null)::int as unk,
           count(*) filter (where is_est)::int as est_cnt
      from lane_rows
     group by origin_country, destination_country, service_key
  ) l;

  -- Missing cost source diagnostics (report 'cost source missing' per line without inventing zeroes)
  select coalesce(jsonb_agg(x), '[]'::jsonb)
    into v_missing_sources
    from (
      select 'ds_order_costs'::text as source, 'dropship_goods_cogs'::text as line, 'cost source missing'::text as status,
             count(*)::int as missing_count
        from public.store_orders so
        left join public.ds_order_costs oc on oc.store_order_id = so.id
       where (v_include_test or not coalesce(so.is_test, false))
         and so.cancelled_at is null and so.payment_state in ('paid', 'held')
         and so.created_at >= v_from_ts and so.created_at < v_to_ts
         and (v_org_filter is null or so.org_id = v_org_filter)
         and (oc.store_order_id is null or oc.goods_cost_basis in ('none', 'mixed'))
      having count(*) > 0
      union all
      select 'orders.supplier_cost_minor', 'b2b_goods_cogs', 'cost source missing', count(*)::int
        from public.orders o
        left join public.quotes q on q.id = o.quote_id
       where (v_include_test or not coalesce(o.is_seed, false))
         and o.status <> 'cancelled' and o.total_cents > 0
         and o.created_at >= v_from_ts and o.created_at < v_to_ts
         and (v_org_filter is null or o.org_id = v_org_filter)
         and o.supplier_cost_minor is null and q.supplier_cost_minor is null
      having count(*) > 0
      union all
      select 'operating_expenses', 'fixed_operating_expenses', 'cost source missing', 1
       where v_opex_status = 'unknown'
    ) x;

  -- Loss-making quotes check (flag only; read-only via _pricing_eval_quote_loss_flag)
  select coalesce(jsonb_agg(public._pricing_eval_quote_loss_flag('quote', q.id)), '[]'::jsonb)
    into v_loss_quotes
    from public.quotes q
    join public.rfqs r on r.id = q.rfq_id
   where (v_include_test or not coalesce(q.is_seed, false))
     and q.status in ('draft', 'sent', 'viewed', 'approved')
     and q.created_at >= v_from_ts and q.created_at < v_to_ts
     and (v_org_filter is null or r.org_id = v_org_filter)
     and (
       q.supplier_cost_minor is null
       or (q.unit_price_cents::bigint * q.quantity::bigint + coalesce(q.shipping_cents, 0)) < (q.supplier_cost_minor::bigint * q.quantity::bigint)
     );

  return jsonb_build_object(
    'currency', v_cur,
    'from', v_from_date,
    'to', v_to_date,
    'as_of_date', v_as_of_date,
    'scope', v_scope,
    'profit_status', case when v_profit_status = 'unknown' or v_opex_status = 'unknown' then 'unknown' else v_profit_status end,
    'cost_source_status', v_cost_source_status,
    'summary', jsonb_build_object(
      'revenue_minor', v_rev_minor,
      'goods_cogs_minor', case when v_goods_cost_complete then v_goods_cogs_minor else null end,
      'actual_variable_cost_minor', v_actual_var_cost_minor,
      'estimated_variable_cost_minor', v_est_var_cost_minor,
      'direct_variable_costs_minor', case when v_all_cost_complete then v_direct_var_cost_minor else null end,
      'gross_profit_minor', v_gross_profit_minor,
      'gross_profit_status', case when v_goods_cost_complete then case when v_has_estimated then 'estimated' else 'known' end else 'unknown' end,
      'contribution_minor', v_contribution_minor,
      'contribution_status', v_profit_status,
      'contribution_margin', case when v_contribution_margin is not null then round(v_contribution_margin, 6) else null end,
      'contribution_margin_bp', v_contribution_margin_bp,
      'fixed_opex_minor', v_fixed_opex_minor,
      'opex_status', v_opex_status,
      'break_even_sales_minor', v_break_even_sales_minor,
      'break_even_status', v_break_even_status,
      'remaining_break_even_minor', v_remaining_break_even_minor,
      'required_daily_order_volume', v_required_daily_order_volume,
      'required_daily_order_volume_status', v_required_daily_volume_status,
      'projected_month_end_operating_profit_minor', v_projected_month_end_op_profit_minor,
      'projected_operating_profit_status', v_projected_op_profit_status,
      'mtd_contribution_minor', v_mtd_contribution_minor,
      'elapsed_days', v_elapsed_days,
      'days_in_month', v_days_in_month,
      'remaining_days_in_month', v_remaining_days,
      'order_count', v_order_count,
      'unknown_cost_count', v_unknown_cost_count,
      'estimated_cost_count', v_estimated_cost_count,
      'actual_cost_count', v_actual_cost_count
    ),
    'daily_contribution', v_daily,
    'monthly_contribution', v_monthly,
    'by_department', v_by_department,
    'by_cost_centre', v_by_cost_centre,
    'by_customer', v_by_customer,
    'by_product', v_by_product,
    'by_shipping_lane', v_by_lane,
    'missing_cost_sources', v_missing_sources,
    'loss_making_quotes', v_loss_quotes
  );
end $$;

revoke all on function public.pricing_profitability_report(date, date, jsonb) from public, anon;
grant execute on function public.pricing_profitability_report(date, date, jsonb) to authenticated, service_role;
