-- 333 · Pricing v2 · Revenue Leakage Control (Read-Only Detectors, Drill-Down, Audited Dismissal, Scheduled Daily Scan)
--
-- Scope:
--   1. Immutable run & finding tables (`revenue_leakage_runs`, `revenue_leakage_findings`) storing metadata & evidence refs only
--      (NO commercial values in tables, logs, or notifications; DELETE physically blocked; updates blocked except audited dismissal).
--   2. Staff RPCs (finance/pricing permission; NO step-up required for read/scan; dismissal requires reason + audit, different approver not required):
--      - `run_revenue_leakage_scan(p_trigger_source, p_from, p_to, p_org_id)`: read-only across all financial/business tables; implements all 11 detectors:
--          (1)  completed_without_billing
--          (2)  chargeable_delivered_unpaid
--          (3)  missing_invoice_record
--          (4)  duplicate_deduction
--          (5)  duplicate_refund
--          (6)  incorrect_free_classification (existing zero rows reported as 'review', never auto-converted)
--          (7)  unapproved_discount
--          (8)  expired_pricing_config
--          (9)  unbilled_warehouse_activity
--          (10) carrier_cost_exceeds_shipping_charge (uses M305 cost centre data: exp:shipping:carrier / ds_order_costs vs shipping revenue)
--          (11) negative_contribution
--        Mandatory exclusions enforced across detectors & recorded in `exclusions_checked[]` on every finding:
--          - Legitimately FREE (explicit zero rate per owner rule) / trial / RFQ credit
--          - Approved credit arrangements (`customer_credit_terms` active + `credit_reservations`)
--          - Contractual inclusions (`INCLUDED` lines / `customer_contract_rates` / `orders.inspection_status = 'INCLUDED'` / `pools.qc_included` / FCA `buyer_collects`)
--      - `list_revenue_leakage_runs(p_limit, p_offset)`
--      - `list_revenue_leakage_findings(p_kind, p_department, p_from, p_to, p_status, p_run_id, p_limit, p_offset, p_latest_only)`
--      - `revenue_leakage_summary(p_run_id)`
--      - `dismiss_revenue_leakage_finding(p_finding_id, p_reason)` (audited; different approver NOT required; never deletes rows)
--   3. Daily `pg_cron` job `octopus-revenue-leakage-scan` (01:30 UTC daily) + `/api/cron/revenue-leakage-scan` support.
--
-- Down: docs/pricing-v2/wip/20261101000333_pv2_revenue_leakage.down.sql

-- ── 1. Tables: revenue_leakage_runs & revenue_leakage_findings ─────────────────────────────────────────────────
create table if not exists public.revenue_leakage_runs (
  id uuid primary key default gen_random_uuid(),
  run_at timestamptz not null default now(),
  triggered_by uuid references auth.users(id) on delete set null,
  trigger_source text not null default 'cron' check (trigger_source in ('cron', 'manual')),
  status text not null check (status in ('clean', 'findings_found')),
  finding_count integer not null default 0 check (finding_count >= 0),
  counts_by_kind jsonb not null default '{}'::jsonb,
  counts_by_department jsonb not null default '{}'::jsonb,
  window_from timestamptz null,
  window_to timestamptz null,
  scoped_org_id uuid null references public.organizations(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists revenue_leakage_runs_at_idx on public.revenue_leakage_runs (run_at desc, id desc);

alter table public.revenue_leakage_runs enable row level security;
revoke all on table public.revenue_leakage_runs from public, anon, authenticated;
grant all on table public.revenue_leakage_runs to service_role;
grant select (
  id, run_at, trigger_source, status, finding_count,
  counts_by_kind, counts_by_department, window_from, window_to, scoped_org_id, created_at
) on table public.revenue_leakage_runs to authenticated;

drop policy if exists revenue_leakage_runs_staff_read on public.revenue_leakage_runs;
create policy revenue_leakage_runs_staff_read on public.revenue_leakage_runs
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
  );

create table if not exists public.revenue_leakage_findings (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.revenue_leakage_runs(id) on delete restrict,
  finding_key text not null,
  kind text not null check (kind in (
    'completed_without_billing',
    'chargeable_delivered_unpaid',
    'missing_invoice_record',
    'duplicate_deduction',
    'duplicate_refund',
    'incorrect_free_classification',
    'unapproved_discount',
    'expired_pricing_config',
    'unbilled_warehouse_activity',
    'carrier_cost_exceeds_shipping_charge',
    'negative_contribution'
  )),
  severity text not null default 'medium' check (severity in ('low', 'medium', 'high', 'critical')),
  department text not null check (department in ('SRC', 'MMB', 'POOL', 'TK', '3PL', 'SHIP', 'DS', 'ADS', 'SAAS', 'WALLET', 'PLATFORM')),
  org_id uuid null references public.organizations(id) on delete set null,
  ref_type text not null,
  ref_id text not null,
  evidence_refs jsonb not null default '[]'::jsonb,
  exclusions_checked text[] not null default '{}'::text[],
  summary text not null,
  occurred_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'review', 'dismissed')),
  dismiss_reason text null check (dismiss_reason is null or length(btrim(dismiss_reason)) >= 5),
  dismissed_by uuid null references auth.users(id) on delete set null,
  dismissed_at timestamptz null,
  created_at timestamptz not null default now(),
  constraint revenue_leakage_findings_dismiss_shape check (
    (status = 'dismissed') = (dismissed_at is not null and dismiss_reason is not null)
  )
);

create index if not exists revenue_leakage_findings_run_idx on public.revenue_leakage_findings (run_id, kind, department);
create index if not exists revenue_leakage_findings_filter_idx on public.revenue_leakage_findings (status, kind, department, occurred_at desc);
create index if not exists revenue_leakage_findings_key_idx on public.revenue_leakage_findings (finding_key, created_at desc);

alter table public.revenue_leakage_findings enable row level security;
revoke all on table public.revenue_leakage_findings from public, anon, authenticated;
grant all on table public.revenue_leakage_findings to service_role;
grant select (
  id, run_id, finding_key, kind, severity, department, org_id,
  ref_type, ref_id, evidence_refs, exclusions_checked, summary,
  occurred_at, status, dismiss_reason, dismissed_by, dismissed_at, created_at
) on table public.revenue_leakage_findings to authenticated;

drop policy if exists revenue_leakage_findings_staff_read on public.revenue_leakage_findings;
create policy revenue_leakage_findings_staff_read on public.revenue_leakage_findings
  for select to authenticated
  using (
    public.is_staff()
    and not public.distributor_restricted()
    and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
  );

-- Immutability guards: findings and runs can NEVER be deleted; findings only update for audited dismissal.
create or replace function public.guard_revenue_leakage_runs_immutable()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'REVENUE_LEAKAGE_IMMUTABLE: leakage runs cannot be deleted or overwritten';
end $$;

revoke all on function public.guard_revenue_leakage_runs_immutable() from public, anon, authenticated;
grant execute on function public.guard_revenue_leakage_runs_immutable() to service_role;

drop trigger if exists trg_guard_revenue_leakage_runs_del on public.revenue_leakage_runs;
create trigger trg_guard_revenue_leakage_runs_del
  before delete on public.revenue_leakage_runs
  for each row execute function public.guard_revenue_leakage_runs_immutable();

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

drop trigger if exists trg_guard_revenue_leakage_findings on public.revenue_leakage_findings;
create trigger trg_guard_revenue_leakage_findings
  before update or delete on public.revenue_leakage_findings
  for each row execute function public.guard_revenue_leakage_findings_immutable();

-- ── 2. Read-only exclusion helpers (service_role only) ─────────────────────────────────────────────────────────
create or replace function public._leakage_has_active_credit(
  p_org_id uuid,
  p_target_type text default null,
  p_target_id uuid default null,
  p_order_id uuid default null,
  p_as_of timestamptz default now()
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.credit_reservations cr
      join public.customer_credit_terms ct on ct.id = cr.credit_terms_id
     where cr.org_id = p_org_id
       and ct.status = 'active'
       and not coalesce(ct.overdue_blocked, false)
       and cr.status in ('reserved', 'invoiced')
       and (
         (p_order_id is not null and cr.order_id = p_order_id)
         or (p_target_id is not null and cr.target_id = p_target_id and (p_target_type is null or cr.target_type = p_target_type))
       )
       and (
         cr.invoice_id is null
         or exists (
           select 1 from public.documents d
            where d.id = cr.invoice_id
              and coalesce(d.status, '') not in ('void', 'cancelled')
              and (d.due_at is null or d.due_at >= coalesce(p_as_of, now()))
         )
         or (cr.created_at + make_interval(days => greatest(1, coalesce(cr.net_days, ct.net_days, 30)))) >= coalesce(p_as_of, now())
       )
  );
$$;

revoke all on function public._leakage_has_active_credit(uuid, text, uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public._leakage_has_active_credit(uuid, text, uuid, uuid, timestamptz) to service_role;

create or replace function public._leakage_has_contract_inclusion(
  p_org_id uuid,
  p_service_code text default null,
  p_product_id uuid default null,
  p_warehouse_code text default null,
  p_as_of timestamptz default now()
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_org_id is not null and exists (
    select 1
      from public.customer_contract_rates ccr
     where ccr.org_id = p_org_id
       and ccr.status = 'active'
       and (ccr.effective_from is null or ccr.effective_from <= coalesce(p_as_of, now()))
       and (ccr.effective_to is null or ccr.effective_to > coalesce(p_as_of, now()))
       and (p_service_code is null or ccr.service_code is null or ccr.service_code = p_service_code)
       and (p_product_id is null or ccr.product_id is null or ccr.product_id = p_product_id)
       and (p_warehouse_code is null or ccr.warehouse_code is null or ccr.warehouse_code = p_warehouse_code)
       and (
         ccr.rate_status = 'INCLUDED'
         or (ccr.rate_status in ('FIXED', 'USAGE') and ccr.amount_minor = 0)
         or ccr.discount_bp = 10000
       )
  );
$$;

revoke all on function public._leakage_has_contract_inclusion(uuid, text, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public._leakage_has_contract_inclusion(uuid, text, uuid, text, timestamptz) to service_role;

create or replace function public._leakage_has_contract_or_promo_discount(
  p_org_id uuid,
  p_service_code text default null,
  p_product_id uuid default null,
  p_division_code text default null,
  p_as_of timestamptz default now()
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (
    p_org_id is not null
    and exists (
      select 1
        from public.customer_contract_rates ccr
       where ccr.org_id = p_org_id
         and ccr.status = 'active'
         and (ccr.effective_from is null or ccr.effective_from <= coalesce(p_as_of, now()))
         and (ccr.effective_to is null or ccr.effective_to > coalesce(p_as_of, now()))
         and (p_service_code is null or ccr.service_code is null or ccr.service_code = p_service_code)
         and (p_product_id is null or ccr.product_id is null or ccr.product_id = p_product_id)
         and (p_division_code is null or ccr.division_code is null or ccr.division_code = p_division_code)
         and (ccr.discount_bp is not null or ccr.amount_minor is not null or ccr.rate_status = 'INCLUDED')
    )
  ) or exists (
    select 1
      from public.promotion_rules pr
     where pr.status = 'active'
       and (pr.effective_from is null or pr.effective_from <= coalesce(p_as_of, now()))
       and (pr.effective_to is null or pr.effective_to > coalesce(p_as_of, now()))
       and (pr.org_id is null or pr.org_id = p_org_id)
       and (p_service_code is null or pr.service_code is null or pr.service_code = p_service_code)
       and (p_division_code is null or pr.division_code is null or pr.division_code = p_division_code)
  );
$$;

revoke all on function public._leakage_has_contract_or_promo_discount(uuid, text, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public._leakage_has_contract_or_promo_discount(uuid, text, uuid, text, timestamptz) to service_role;

create or replace function public._leakage_dept_from_division(p_div_id uuid, p_fallback text default 'PLATFORM')
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select case upper(d.code)
      when 'SRC' then 'SRC'
      when 'MMB' then 'MMB'
      when 'POOL' then 'POOL'
      when 'TK' then 'TK'
      when '3PL' then '3PL'
      when 'SHIP' then 'SHIP'
      when 'DS' then 'DS'
      else 'PLATFORM'
    end from public.divisions d where d.id = p_div_id),
    coalesce(p_fallback, 'PLATFORM')
  );
$$;

revoke all on function public._leakage_dept_from_division(uuid, text) from public, anon, authenticated;
grant execute on function public._leakage_dept_from_division(uuid, text) to service_role;

-- ── 3. Main Scan RPC: run_revenue_leakage_scan ─────────────────────────────────────────────────────────────────
-- Strictly read-only across financial/business tables (writes only run/finding metadata + optional count-only staff alert).
create or replace function public.run_revenue_leakage_scan(
  p_trigger_source text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_org_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
  -- 6a. RFQs marked FREE / zero fee where active policy (service_rate_versions or service_prices) is chargeable (> 0)
  for r in
    select q.id, q.code, q.org_id, q.division_id, q.created_at
      from public.rfqs q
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
         -- Active governed service_rate_versions says chargeable
         exists (
           select 1 from public.service_rate_versions srv
            where srv.service_code = case when exists (select 1 from public.dropship_product_requests dpr where dpr.rfq_id = q.id) then 'dropship_request' else 'rfq' end
              and srv.status = 'active'
              and (srv.effective_from is null or srv.effective_from <= q.created_at)
              and (srv.effective_to is null or srv.effective_to > q.created_at)
              and srv.rate_status in ('FIXED', 'USAGE')
              and coalesce(srv.amount_minor, 0) > 0
         )
         or (
           -- Legacy service_prices says chargeable (only if no active governed row sets explicit 0 FREE)
           not exists (
             select 1 from public.service_rate_versions srv
              where srv.service_code = case when exists (select 1 from public.dropship_product_requests dpr where dpr.rfq_id = q.id) then 'dropship_request' else 'rfq' end
                and srv.status = 'active'
                and (srv.effective_from is null or srv.effective_from <= q.created_at)
                and (srv.effective_to is null or srv.effective_to > q.created_at)
                and (srv.rate_status in ('UNSET', 'DISABLED', 'INCLUDED', 'QUOTE_REQUIRED') or coalesce(srv.amount_minor, 0) = 0)
           )
           and exists (
             select 1 from public.service_prices sp
              where sp.service_code = case when exists (select 1 from public.dropship_product_requests dpr where dpr.rfq_id = q.id) then 'dropship_request' else 'rfq' end
                and sp.currency = q.currency
                and coalesce(sp.amount_minor, 0) > 0
           )
         )
       )
       and not public._leakage_has_contract_inclusion(q.org_id, 'rfq', q.product_id, null, q.created_at)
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

  -- 6b. service_requests marked FREE / zero fee where active service policy is chargeable (> 0)
  for r in
    select sr.id, sr.code, sr.org_id, sr.service_code, sr.division_id, sr.created_at
      from public.service_requests sr
     where not coalesce(sr.is_seed, false)
       and coalesce(sr.fee_minor, 0) = 0
       and coalesce(sr.pricing_status, '') <> 'QUOTE_REQUIRED'
       and coalesce(sr.paid_via, '') not in ('trial', 'credit', 'allowance')
       and (p_org_id is null or sr.org_id = p_org_id)
       and (p_from is null or sr.created_at >= p_from)
       and (p_to is null or sr.created_at < p_to)
       and (
         exists (
           select 1 from public.service_rate_versions srv
            where srv.service_code = sr.service_code
              and srv.status = 'active'
              and (srv.effective_from is null or srv.effective_from <= sr.created_at)
              and (srv.effective_to is null or srv.effective_to > sr.created_at)
              and srv.rate_status in ('FIXED', 'USAGE')
              and coalesce(srv.amount_minor, 0) > 0
         )
         or (
           not exists (
             select 1 from public.service_rate_versions srv
              where srv.service_code = sr.service_code
                and srv.status = 'active'
                and (srv.effective_from is null or srv.effective_from <= sr.created_at)
                and (srv.effective_to is null or srv.effective_to > sr.created_at)
                and (srv.rate_status in ('UNSET', 'DISABLED', 'INCLUDED', 'QUOTE_REQUIRED') or coalesce(srv.amount_minor, 0) = 0)
           )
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

  -- 7d. Captured billable_events (> 0) below active service_rate_versions (> 0) without approved promo/contract/override
  for r in
    select be.id, be.event_key, be.org_id, be.division_id, be.service_code, be.created_at
      from public.billable_events be
      join public.service_rate_versions srv
        on srv.service_code = be.service_code
       and srv.status = 'active'
       and srv.rate_status in ('FIXED', 'USAGE')
       and coalesce(srv.amount_minor, 0) > 0
       and srv.currency = be.currency
       and (srv.effective_from is null or srv.effective_from <= be.created_at)
       and (srv.effective_to is null or srv.effective_to > be.created_at)
     where be.status = 'captured'
       and coalesce(be.amount_minor, 0) > 0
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
end $$;

revoke all on function public.run_revenue_leakage_scan(text, timestamptz, timestamptz, uuid) from public, anon;
grant execute on function public.run_revenue_leakage_scan(text, timestamptz, timestamptz, uuid) to authenticated, service_role;

-- ── 4. Drill-down & Summary & Dismissal RPCs ───────────────────────────────────────────────────────────────────
create or replace function public.list_revenue_leakage_runs(
  p_limit integer default 20,
  p_offset integer default 0
)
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

  return coalesce((
    select jsonb_agg(to_jsonb(r) order by r.run_at desc, r.id desc)
      from (
        select id, run_at, trigger_source, status, finding_count,
               counts_by_kind, counts_by_department, window_from, window_to, scoped_org_id, created_at
          from public.revenue_leakage_runs
         order by run_at desc, id desc
         limit greatest(1, least(coalesce(p_limit, 20), 200))
         offset greatest(0, coalesce(p_offset, 0))
      ) r
  ), '[]'::jsonb);
end $$;

revoke all on function public.list_revenue_leakage_runs(integer, integer) from public, anon;
grant execute on function public.list_revenue_leakage_runs(integer, integer) to authenticated, service_role;

create or replace function public.list_revenue_leakage_findings(
  p_kind text default null,
  p_department text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_status text default null,
  p_run_id uuid default null,
  p_limit integer default 100,
  p_offset integer default 0,
  p_latest_only boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_run_id uuid := p_run_id;
  v_kind text := nullif(btrim(coalesce(p_kind, '')), '');
  v_dept text := nullif(upper(btrim(coalesce(p_department, ''))), '');
  v_status text := nullif(lower(btrim(coalesce(p_status, ''))), '');
begin
  if auth.uid() is not null and not (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if v_run_id is null and coalesce(p_latest_only, true) then
    select id into v_run_id from public.revenue_leakage_runs order by run_at desc, id desc limit 1;
  end if;

  return coalesce((
    select jsonb_agg(to_jsonb(f) order by f.occurred_at desc, f.created_at desc, f.id desc)
      from (
        select id, run_id, finding_key, kind, severity, department, org_id,
               ref_type, ref_id, evidence_refs, exclusions_checked, summary,
               occurred_at, status, dismiss_reason, dismissed_by, dismissed_at, created_at
          from public.revenue_leakage_findings
         where (v_run_id is null or run_id = v_run_id)
           and (v_kind is null or kind = v_kind)
           and (v_dept is null or department = v_dept)
           and (v_status is null or status = v_status)
           and (p_from is null or occurred_at >= p_from)
           and (p_to is null or occurred_at < p_to)
         order by occurred_at desc, created_at desc, id desc
         limit greatest(1, least(coalesce(p_limit, 100), 500))
         offset greatest(0, coalesce(p_offset, 0))
      ) f
  ), '[]'::jsonb);
end $$;

revoke all on function public.list_revenue_leakage_findings(text, text, timestamptz, timestamptz, text, uuid, integer, integer, boolean) from public, anon;
grant execute on function public.list_revenue_leakage_findings(text, text, timestamptz, timestamptz, text, uuid, integer, integer, boolean) to authenticated, service_role;

create or replace function public.revenue_leakage_summary(
  p_run_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_run public.revenue_leakage_runs;
begin
  if auth.uid() is not null and not (
    public.is_staff() and not public.distributor_restricted()
    and (public.can('pricing', 'view') or public.can('finance', 'view') or public.is_admin())
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if p_run_id is not null then
    select * into v_run from public.revenue_leakage_runs where id = p_run_id;
  else
    select * into v_run from public.revenue_leakage_runs order by run_at desc, id desc limit 1;
  end if;

  if v_run.id is null then
    return jsonb_build_object(
      'run_id', null, 'status', 'clean', 'total', 0,
      'by_kind', '{}'::jsonb, 'by_department', '{}'::jsonb, 'by_status', '{}'::jsonb
    );
  end if;

  return jsonb_build_object(
    'run_id', v_run.id,
    'run_at', v_run.run_at,
    'trigger_source', v_run.trigger_source,
    'status', v_run.status,
    'total', (select count(*)::int from public.revenue_leakage_findings where run_id = v_run.id),
    'by_kind', coalesce((
      select jsonb_object_agg(k, cnt)
        from (select kind as k, count(*)::int as cnt from public.revenue_leakage_findings where run_id = v_run.id group by kind) t
    ), '{}'::jsonb),
    'by_department', coalesce((
      select jsonb_object_agg(d, cnt)
        from (select department as d, count(*)::int as cnt from public.revenue_leakage_findings where run_id = v_run.id group by department) t
    ), '{}'::jsonb),
    'by_status', coalesce((
      select jsonb_object_agg(s, cnt)
        from (select status as s, count(*)::int as cnt from public.revenue_leakage_findings where run_id = v_run.id group by status) t
    ), '{}'::jsonb)
  );
end $$;

revoke all on function public.revenue_leakage_summary(uuid) from public, anon;
grant execute on function public.revenue_leakage_summary(uuid) to authenticated, service_role;

create or replace function public.dismiss_revenue_leakage_finding(
  p_finding_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_f public.revenue_leakage_findings;
  v_old_status text;
begin
  if v_uid is not null and not (
    public.is_staff()
    and not public.distributor_restricted()
    and (
      public.can('pricing', 'propose')
      or public.can('pricing', 'approve')
      or public.can('finance', 'edit')
      or public.can('finance', 'approve')
      or public.is_admin()
    )
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if v_reason is null or length(v_reason) < 5 then
    raise exception 'REASON_REQUIRED: dismissal reason must be at least 5 characters' using errcode = 'P0001';
  end if;

  select * into v_f from public.revenue_leakage_findings where id = p_finding_id for update;
  if v_f.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_f.status = 'dismissed' then
    return jsonb_build_object(
      'ok', true, 'id', v_f.id, 'status', v_f.status,
      'dismissed_by', v_f.dismissed_by, 'dismissed_at', v_f.dismissed_at,
      'already_dismissed', true
    );
  end if;
  v_old_status := v_f.status;

  perform set_config('octopus.allow_leakage_dismiss', 'true', true);
  begin
    update public.revenue_leakage_findings
       set status = 'dismissed',
           dismiss_reason = left(v_reason, 500),
           dismissed_by = v_uid,
           dismissed_at = now()
     where id = p_finding_id
     returning * into v_f;
  exception when others then
    perform set_config('octopus.allow_leakage_dismiss', '', true);
    raise;
  end;
  perform set_config('octopus.allow_leakage_dismiss', '', true);

  perform public.write_audit(
    'pricing.leakage_finding_dismissed',
    'revenue_leakage_findings',
    v_f.id::text,
    jsonb_build_object(
      'kind', v_f.kind,
      'department', v_f.department,
      'ref_type', v_f.ref_type,
      'ref_id', v_f.ref_id,
      'previous_status', v_old_status,
      'dismiss_reason', v_f.dismiss_reason
    )
  );

  return jsonb_build_object(
    'ok', true,
    'id', v_f.id,
    'status', v_f.status,
    'dismiss_reason', v_f.dismiss_reason,
    'dismissed_by', v_f.dismissed_by,
    'dismissed_at', v_f.dismissed_at,
    'already_dismissed', false
  );
end $$;

revoke all on function public.dismiss_revenue_leakage_finding(uuid, text) from public, anon;
grant execute on function public.dismiss_revenue_leakage_finding(uuid, text) to authenticated, service_role;

-- ── 5. Daily pg_cron job: octopus-revenue-leakage-scan ─────────────────────────────────────────────────────────
do $$
begin
  if to_regnamespace('cron') is not null then
    if exists (select 1 from cron.job where jobname = 'octopus-revenue-leakage-scan') then
      perform cron.unschedule('octopus-revenue-leakage-scan');
    end if;
    perform cron.schedule('octopus-revenue-leakage-scan', '30 1 * * *', 'select public.run_revenue_leakage_scan(''cron'')');
  end if;
end $$;
